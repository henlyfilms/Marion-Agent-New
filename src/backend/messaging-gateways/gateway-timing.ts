export interface GatewayClock {
  now(): number;
  sleep(ms: number, signal: AbortSignal): Promise<void>;
  random(): number;
}

export const SYSTEM_GATEWAY_CLOCK: GatewayClock = {
  now: () => Date.now(),
  sleep: (ms, signal) =>
    new Promise((resolve) => {
      if (signal.aborted) return resolve();
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        resolve();
      }
      signal.addEventListener("abort", done, { once: true });
    }),
  random: () => Math.random(),
};

export interface GatewayBackoff {
  firstMs: number;
  maxMs: number;
}

export const GATEWAY_BACKOFF: GatewayBackoff = { firstMs: 1_000, maxMs: 60_000 };
export const GATEWAY_RETRY_AFTER_MAX_MS = 15 * 60_000;
export const GATEWAY_SEND_ATTEMPTS = 4;

export function backoffDelay(attempt: number, backoff: GatewayBackoff, random: number): number {
  const exponent = Math.min(Math.max(attempt, 0), 16);
  const ceiling = Math.min(backoff.maxMs, backoff.firstMs * 2 ** exponent);
  const floor = ceiling / 2;
  return Math.round(floor + (ceiling - floor) * Math.min(Math.max(random, 0), 1));
}

export function retryAfterMs(seconds: unknown, fallbackMs: number): number {
  const value = typeof seconds === "string" ? Number(seconds) : typeof seconds === "number" ? seconds : Number.NaN;
  if (!Number.isFinite(value) || value < 0) return fallbackMs;
  return Math.min(Math.ceil(value * 1000), GATEWAY_RETRY_AFTER_MAX_MS);
}
