import { afterEach, expect, it, vi } from "vitest";
import { createMeterAudio } from "./voice-meter-audio";

afterEach(() => vi.unstubAllGlobals());

it("measures the microphone without opening the speakers, because that can stop the window", () => {
  const options: unknown[] = [];
  vi.stubGlobal(
    "AudioContext",
    class {
      constructor(given: unknown) {
        options.push(given);
      }
    },
  );
  createMeterAudio();
  expect(options).toEqual([{ latencyHint: "interactive", sinkId: { type: "none" } }]);
});
