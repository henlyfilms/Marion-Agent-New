const METER_AUDIO = { latencyHint: "interactive", sinkId: { type: "none" } } as const;

export function createMeterAudio(): AudioContext {
  return new AudioContext(METER_AUDIO);
}
