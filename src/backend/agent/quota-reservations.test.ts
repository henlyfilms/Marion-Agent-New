import type { AccountUsageWindow } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import { normalizeAccountUsage } from "./account-usage";
import { QuotaReservations } from "./quota-reservations";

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
});
