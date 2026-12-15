import type { AccountUsage, AccountUsageWindow } from "@marion/contracts/ipc";
import { describe, expect, it, vi } from "vitest";
import { normalizeAccountUsage } from "./account-usage";
import { QuotaReservations, UNKNOWN_USAGE_TURN_LIMIT } from "./quota-reservations";

function quotaWindow(usedPercent: number, windowDurationMins = 300): AccountUsageWindow {
  return { usedPercent, windowDurationMins, resetsAt: Math.ceil(Date.now() / 1_000) + 1_800 };
}

describe("QuotaReservations", () => {
  it("counts both the common Codex window and the selected model bucket", () => {
    const ledger = new QuotaReservations();
    const shared = { limitId: "codex", primary: quotaWindow(96), secondary: null };
    const usage = {
      rateLimits: shared,
      rateLimitsByLimitId: {
        codex: shared,
        one: { limitId: "one", normalModelSlug: "model-one", primary: quotaWindow(0), secondary: null },
        two: { limitId: "two", normalModelSlug: "model-two", primary: quotaWindow(0), secondary: null },
      },
    };
    const read = (model: string, accountId: string | null = null) =>
      ledger.reading({ provider: "codex", accountId, model }, normalizeAccountUsage(usage, model, true));
    const first = read("model-one").reserve();
    if (!("lease" in first)) throw new Error("Expected the first account slot.");
    expect(read("model-two").reserve()).toMatchObject({ limited: true, waitsForRelease: true });
    expect(read("model-two", "other-account").reserve()).toHaveProperty("lease");
    first.lease();
    first.lease();
    expect(read("model-two").reserve()).toHaveProperty("lease");
  });

  it("shares Claude account windows and isolates family windows", () => {
    const ledger = new QuotaReservations();
    const common = quotaWindow(0, 10_080);
    const groups = [
      { name: "opus", models: ["opus"], primary: null, secondary: quotaWindow(97, 10_080) },
      { name: "sonnet", models: ["sonnet"], primary: null, secondary: quotaWindow(97, 10_080) },
    ];
    const read = (family: string, weekly = common) =>
      ledger.reading(
        { provider: "claude", accountId: null, model: `claude-${family}-5-5` },
        { limits: [{ id: "claude", primary: quotaWindow(0), secondary: weekly, groups }] },
      );
    expect(read("opus").reserve()).toHaveProperty("lease");
    expect(read("opus").reserve()).toMatchObject({ limited: true, waitsForRelease: true });
    expect(read("sonnet").reserve()).toHaveProperty("lease");
    expect(read("haiku", quotaWindow(98, 10_080)).reserve()).toMatchObject({ limited: true });
  });

  it("lets recovery use reserved capacity only while there is still room", () => {
    const ledger = new QuotaReservations();
    const read = (used: number) =>
      ledger.reading(
        { provider: "codex", accountId: null, model: "gpt-6.2-sol" },
        { limits: [{ id: "codex", primary: quotaWindow(used), secondary: null }] },
      );
    expect(read(100).reserve(true)).toMatchObject({ limited: true, waitsForRelease: false });
    expect(read(98).reserve()).toMatchObject({ limited: true });
    const wake = read(98).reserve(true);
    if (!("lease" in wake)) throw new Error("Expected access to the recovery reserve.");
    expect(read(98).reserve(true)).toMatchObject({ limited: true, waitsForRelease: true });
    wake.lease();
    expect(read(98).reserve(true)).toHaveProperty("lease");
  });

  it("preserves binding pressure through consecutive failed and partial reads", () => {
    const ledger = new QuotaReservations();
    const read = (limits: AccountUsage["limits"], model = "gpt-6.2-sol") =>
      ledger.reading({ provider: "codex", accountId: null, model }, { limits });
    const shared = { id: "codex", primary: quotaWindow(96), secondary: quotaWindow(20, 10_080) };
    const first = read([shared]).reserve();
    if (!("lease" in first)) throw new Error("Expected the first lease.");
    const delayed = read([]);
    expect(delayed.reserve()).toMatchObject({ limited: true, waitsForRelease: true });
    expect(read([], "gpt-6.2-other").reserve()).toMatchObject({ limited: true });
    const partial = { ...shared, primary: null };
    expect(read([partial]).reserve()).toMatchObject({ limited: true });
    const failed = { ...partial, secondary: null, readFailed: true } as const;
    expect(read([failed]).reserve()).toMatchObject({ limited: true });
    first.lease();

    const recovery = read([{ ...shared, primary: quotaWindow(20) }]);
    expect(recovery.check()).toMatchObject({ limited: false });
    expect(recovery.reserve()).toHaveProperty("lease");
    expect(recovery.reserve()).toHaveProperty("lease");
  });

  it("bounds cold unknown admission across models and roles, with account isolation", () => {
    const released = vi.fn();
    const ledger = new QuotaReservations(released);
    const unknown = (accountId: string | null, model: string) =>
      ledger.reading({ provider: "codex", accountId, model }, { limits: [] });
    const reporter = unknown(null, "gpt-6.2-sol").reserve();
    if (!("lease" in reporter)) throw new Error("Expected one bounded admission.");
    for (let turn = 1; turn < UNKNOWN_USAGE_TURN_LIMIT; turn += 1)
      expect(unknown(null, "gpt-6.2-sol").reserve()).toHaveProperty("lease");
    expect(unknown(null, "gpt-6.2-sol").reserve()).toMatchObject({ limited: true, waitsForRelease: true });
    expect(unknown(null, "gpt-6.2-other").reserve(true)).toMatchObject({ limited: true, waitsForRelease: true });
    expect(unknown("another-account", "gpt-6.2-sol").reserve()).toHaveProperty("lease");
    reporter.lease();
    reporter.lease();
    expect(released).toHaveBeenCalledOnce();
    expect(unknown(null, "gpt-6.2-other").reserve(true)).toHaveProperty("lease");
  });

  it("lets one owner message try an exhausted model, and keeps the limit for other work", () => {
    const ledger = new QuotaReservations();
    const read = () =>
      ledger.reading(
        { provider: "codex", accountId: null, model: "gpt-6.2-sol" },
        { limits: [{ id: "codex", primary: quotaWindow(100), secondary: null }] },
      );
    expect(read().reserve(false, true)).toHaveProperty("lease");
    expect(read().reserve(false, false)).toMatchObject({ exhausted: true });
    expect(read().reserve(true, false)).toMatchObject({ exhausted: true });
  });

  it("retains hard exhaustion across missing reads until the known reset", () => {
    const now = Math.floor(Date.now() / 1_000) * 1_000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      const ledger = new QuotaReservations();
      const read = (limits: AccountUsage["limits"], model: string) =>
        ledger.reading({ provider: "codex", accountId: null, model }, { limits });
      const beforeReading = read([], "gpt-6.2-other");
      const resetAt = now + 3_600_000;
      const primary = { ...quotaWindow(100), resetsAt: resetAt / 1_000 };
      expect(read([{ id: "codex", primary, secondary: null }], "gpt-6.2-sol").reserve()).toMatchObject({
        limited: true,
        exhausted: true,
      });
      expect(beforeReading.reserve(true)).toMatchObject({ limited: true, exhausted: true });
      clock.mockReturnValue(now + 301_000);
      const missing = read([], "gpt-6.2-other");
      expect(missing.check()).toMatchObject({ limited: true, exhausted: true, resetsAt: resetAt });
      expect(missing.reserve()).toMatchObject({ exhausted: true, waitsForRelease: false });
      expect(missing.reserve(true)).toMatchObject({ exhausted: true, waitsForRelease: false });
      clock.mockReturnValue(resetAt);
      expect(read([{ id: "codex", primary, secondary: null }], "gpt-6.2-sol").check()).toBeNull();
      expect(read([], "gpt-6.2-other").check()).toBeNull();
      for (let turn = 0; turn < UNKNOWN_USAGE_TURN_LIMIT; turn += 1)
        expect(read([], "gpt-6.2-other").reserve(true)).toHaveProperty("lease");
      expect(read([], "gpt-6.2-sol").reserve(true)).toMatchObject({ limited: true, exhausted: false });
      const healthy = read([{ id: "codex", primary: quotaWindow(10), secondary: null }], "gpt-6.2-sol");
      expect(healthy.check()).toMatchObject({ limited: false, exhausted: false });
      expect(healthy.reserve()).toHaveProperty("lease");
    } finally {
      clock.mockRestore();
    }
  });
});
