import type { AccountUsage } from "@marion/contracts/ipc";
import { describe, expect, it, vi } from "vitest";
import { createUsageHoverRefreshGuard, hasSuccessfulUsageReading } from "./usage-hover-refresh";

const OK_USAGE: AccountUsage = {
  limits: [
    {
      id: "codex",
      primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: null },
      secondary: null,
    },
  ],
};

const EMPTY_FAILED_USAGE: AccountUsage = {
  limits: [{ id: "codex", primary: null, secondary: null }],
};

describe("usage hover refresh guard", () => {
  it("throttles rapid hovers within the cooldown window and allows refresh after cooldown", async () => {
    let clock = 10_000;
    const refresh = vi.fn(async () => OK_USAGE);
    const guard = createUsageHoverRefreshGuard({
      refresh,
      cooldownMs: 20_000,
      now: () => clock,
      isOnline: () => true,
    });

    expect(await guard.trigger("server-1")).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(guard.getLastRefreshedAt()).toBe(10_000);

    clock = 15_000;
    expect(await guard.trigger("server-1")).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);

    clock = 31_000;
    expect(await guard.trigger("server-1")).toBe(true);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(guard.getLastRefreshedAt()).toBe(31_000);
  });

  it("deduplicates concurrent in-flight hover refreshes (single-flight)", async () => {
    let resolveFetch!: (usage: AccountUsage) => void;
    const refresh = vi.fn(
      () =>
        new Promise<AccountUsage>((resolve) => {
          resolveFetch = resolve;
        }),
    );
    const guard = createUsageHoverRefreshGuard({ refresh, isOnline: () => true });

    const first = guard.trigger("server-1");
    const second = guard.trigger("server-1");
    expect(refresh).toHaveBeenCalledTimes(1);

    resolveFetch(OK_USAGE);
    expect(await first).toBe(true);
    expect(await second).toBe(true);
  });

  it("never advances lastRefreshedAt on network failure or all-empty readings", async () => {
    const failing = createUsageHoverRefreshGuard({
      refresh: async () => {
        throw new Error("offline");
      },
      isOnline: () => true,
    });
    expect(await failing.trigger("server-1")).toBe(false);
    expect(failing.getLastRefreshedAt()).toBeNull();

    const empty = createUsageHoverRefreshGuard({
      refresh: async () => EMPTY_FAILED_USAGE,
      isOnline: () => true,
    });
    expect(hasSuccessfulUsageReading(EMPTY_FAILED_USAGE)).toBe(false);
    expect(await empty.trigger("server-1")).toBe(false);
    expect(empty.getLastRefreshedAt()).toBeNull();
  });

  it("skips refresh when offline or targetKey is null", async () => {
    const refresh = vi.fn(async () => OK_USAGE);
    const offlineGuard = createUsageHoverRefreshGuard({ refresh, isOnline: () => false });
    expect(await offlineGuard.trigger("server-1")).toBe(false);
    expect(await offlineGuard.trigger(null)).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });
});
