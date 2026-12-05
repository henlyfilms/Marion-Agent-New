import { describe, expect, it } from "vitest";
import {
  PartTextCache,
  speechOnly,
  splitIntoParts,
  TRANSDUCER_PARTS,
  transcribeParts,
} from "./voice-transcription-host";

const SAMPLE_RATE = 16_000;

describe("voice-transcription-host Parakeet optimizations", () => {
  it("splits long 120s recordings into <=30s chunks at quiet pauses", () => {
    const totalSeconds = 120;
    const samples = new Float32Array(totalSeconds * SAMPLE_RATE);
    // Fill with speech-like amplitude, inserting quiet pauses around 27s, 55s, 84s.
    samples.fill(0.25);
    for (const pauseSecond of [27, 55, 84]) {
      samples.fill(0, pauseSecond * SAMPLE_RATE, (pauseSecond + 0.5) * SAMPLE_RATE);
    }

    const parts = splitIntoParts(samples, TRANSDUCER_PARTS);
    expect(parts.length).toBeGreaterThanOrEqual(4);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(TRANSDUCER_PARTS.maximumSamples);
    }
    const totalSamples = parts.reduce((sum, part) => sum + part.length, 0);
    expect(totalSamples).toBe(samples.length);
  });

  it("trims leading and trailing silence while keeping speech margins", () => {
    const samples = new Float32Array(10 * SAMPLE_RATE);
    // Realistic quiet room floor (-60 dB) with speech (-10 dB) from 3s to 6s.
    samples.fill(0.001);
    samples.fill(0.3, 3 * SAMPLE_RATE, 6 * SAMPLE_RATE);
    const trimmed = speechOnly(samples);
    expect(trimmed).toBeDefined();
    expect(trimmed?.length ?? 0).toBeLessThan(samples.length);
    expect(trimmed?.length ?? 0).toBeGreaterThanOrEqual(3 * SAMPLE_RATE);
  });
});

function spokenRecording(seconds: number): Float32Array {
  const samples = new Float32Array(seconds * SAMPLE_RATE);
  let seed = 7;
  for (let index = 0; index < samples.length; index += 1) {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    const noise = seed / 2_147_483_648 - 0.5;
    const second = index / SAMPLE_RATE;
    const paused = second < 1 || second % 9 < 0.6;
    samples[index] = paused ? noise * 0.002 : noise * 0.6;
  }
  return samples;
}

function partsOf(recording: Float32Array): Float32Array[] {
  return splitIntoParts(speechOnly(recording) ?? recording, TRANSDUCER_PARTS);
}

function fakeText(part: Float32Array): string {
  let sum = 0;
  for (const sample of part) sum += Math.abs(sample);
  return `w${part.length}:${Math.round(sum)}`;
}

describe("voice-transcription-host part reuse", () => {
  it("decodes only new audio when a growing recording is sent again, with the same text as a full decode", async () => {
    const full = spokenRecording(125);
    const cache = new PartTextCache();
    const decoded: number[] = [];
    const decodePart = async (part: Float32Array) => {
      decoded.push(part.length);
      return fakeText(part);
    };
    const previews = [40, 70, 100];
    for (const seconds of previews)
      await transcribeParts(partsOf(full.subarray(0, seconds * SAMPLE_RATE)), "model", cache, decodePart);
    decoded.length = 0;

    const finalParts = partsOf(full);
    const text = await transcribeParts(finalParts, "model", cache, decodePart);
    const fresh = finalParts.map(fakeText).join(" ");

    expect(finalParts.length).toBeGreaterThanOrEqual(5);
    expect(text).toBe(fresh);
    expect(decoded.length).toBeLessThanOrEqual(2);
    expect(text.split(" ")).toHaveLength(finalParts.length);
  });

  it("keeps models apart, evicts the oldest part and does not cache a failed decode", async () => {
    const cache = new PartTextCache(2);
    const parts = [new Float32Array([0.1, 0.2]), new Float32Array([0.3]), new Float32Array([0.4])];
    let calls = 0;
    const decodePart = async (part: Float32Array) => {
      calls += 1;
      return fakeText(part);
    };
    await transcribeParts(parts.slice(0, 1), "parakeet", cache, decodePart);
    await transcribeParts(parts.slice(0, 1), "whisper", cache, decodePart);
    expect(calls).toBe(2);
    await transcribeParts(parts, "parakeet", cache, decodePart);
    expect(calls).toBe(4);
    await transcribeParts(parts.slice(1), "parakeet", cache, decodePart);
    expect(calls).toBe(4);
    await transcribeParts(parts.slice(0, 1), "parakeet", cache, decodePart);
    expect(calls).toBe(5);

    const failing = async () => {
      throw new Error("inference-failed");
    };
    const lonely = [new Float32Array([0.9])];
    await expect(transcribeParts(lonely, "parakeet", cache, failing)).rejects.toThrow("inference-failed");
    await transcribeParts(lonely, "parakeet", cache, decodePart);
    expect(calls).toBe(6);
  });
});
