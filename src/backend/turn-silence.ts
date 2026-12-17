import { Effect } from "effect";

const SILENCE_CHECK_MS = 60_000;

export interface SilenceClock {
  now(): number;
  sleep(ms: number): Effect.Effect<void>;
}

export const SYSTEM_SILENCE_CLOCK: SilenceClock = { now: Date.now, sleep: (ms) => Effect.sleep(ms) };

export const silenceCheckPause = Effect.fn("silenceCheckPause")(function* (clock: SilenceClock) {
  const before = clock.now();
  yield* clock.sleep(SILENCE_CHECK_MS);
  const asleep = clock.now() - before - SILENCE_CHECK_MS;
  return asleep > SILENCE_CHECK_MS ? asleep : 0;
});

export function creditSleep(lastActivityAt: number, asleepMs: number, now: number): number {
  return asleepMs > 0 ? Math.min(now, lastActivityAt + asleepMs) : lastActivityAt;
}
