import { describe, expect, it } from "vitest";
import { speechOnly, splitIntoParts, TRANSDUCER_PARTS } from "./voice-transcription-host";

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
