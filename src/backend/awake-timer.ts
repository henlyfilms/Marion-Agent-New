const SLICE_MS = 30_000;
const SLEEP_GAP_MS = 10_000;

export interface AwakeTimer {
  remainingMs(): number;
  cancel(): void;
}

export function startAwakeTimer(ms: number, run: () => void): AwakeTimer {
  let left = ms;
  let sliceStartedAt = Date.now();
  let timer: NodeJS.Timeout;
  const usedOf = (slice: number) => {
    const elapsed = Math.max(0, Date.now() - sliceStartedAt);
    return elapsed - slice > SLEEP_GAP_MS ? slice : elapsed;
  };
  const arm = () => {
    const slice = Math.min(left, SLICE_MS);
    sliceStartedAt = Date.now();
    timer = setTimeout(() => {
      left -= Math.max(slice, usedOf(slice));
      if (left > 0) arm();
      else run();
    }, slice);
    timer.unref?.();
  };
  arm();
  return {
    remainingMs: () => Math.max(0, left - usedOf(Math.min(left, SLICE_MS))),
    cancel: () => clearTimeout(timer),
  };
}
