import type { AccountUsage } from "@marion/contracts/ipc";

export const DEFAULT_USAGE_HOVER_COOLDOWN_MS = 20_000;

export function hasSuccessfulUsageReading(usage: AccountUsage | null | undefined): boolean {
  if (!usage || usage.limits.length === 0) return false;
  return usage.limits.some((limit) => limit.primary !== null || limit.secondary !== null);
}

export interface UsageHoverRefreshGuardOptions {
  refresh: (targetKey: string) => Promise<AccountUsage>;
  cooldownMs?: number | undefined;
  now?: (() => number) | undefined;
  isOnline?: (() => boolean) | undefined;
  onRefreshed?: ((timestamp: number) => void) | undefined;
}

export function createUsageHoverRefreshGuard(options: UsageHoverRefreshGuardOptions) {
  const cooldownMs = options.cooldownMs ?? DEFAULT_USAGE_HOVER_COOLDOWN_MS;
  const now = options.now ?? Date.now;
  const isOnline = options.isOnline ?? (() => (typeof navigator === "undefined" ? true : navigator.onLine));
  let lastRefreshedAt: number | null = null;
  let inFlight: Promise<boolean> | null = null;

  function markRefreshed(timestamp = now()): void {
    lastRefreshedAt = timestamp;
    options.onRefreshed?.(timestamp);
  }

  function reset(): void {
    lastRefreshedAt = null;
  }

  function getLastRefreshedAt(): number | null {
    return lastRefreshedAt;
  }

  function trigger(targetKey: string | null, overrideCooldownMs = cooldownMs): Promise<boolean> {
    if (!targetKey || !isOnline()) return Promise.resolve(false);
    if (inFlight) return inFlight;
    if (lastRefreshedAt !== null && now() - lastRefreshedAt < overrideCooldownMs) {
      return Promise.resolve(false);
    }
    const run = options
      .refresh(targetKey)
      .then((usage) => {
        if (hasSuccessfulUsageReading(usage)) {
          markRefreshed(now());
          return true;
        }
        return false;
      })
      .catch(() => false)
      .finally(() => {
        if (inFlight === run) inFlight = null;
      });
    inFlight = run;
    return run;
  }

  return {
    trigger,
    markRefreshed,
    reset,
    getLastRefreshedAt,
  };
}
