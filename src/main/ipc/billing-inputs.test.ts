import { BILLING_LIMITS } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import {
  parseBillingAddPaymentsInput,
  parseBillingAgentsInput,
  parseBillingBalanceInput,
  parseBillingEditPaymentInput,
  parseBillingKeyInput,
  parseBillingMailReference,
  parseBillingPlanInput,
} from "./billing-inputs";

const payment = { date: "2026-12-09", amountUsd: 108.254, note: " Max " };

describe("billing inputs", () => {
  it("accepts payments, refunds and the mail that a payment answers", () => {
    expect(
      parseBillingAddPaymentsInput({
        service: "claude",
        source: "typed",
        payments: [payment, { ...payment, amountUsd: -5 }],
        mailId: "mail",
      }),
    ).toEqual({
      service: "claude",
      source: "typed",
      payments: [
        { date: "2026-12-09", amountUsd: 108.25, note: "Max" },
        { date: "2026-12-09", amountUsd: -5, note: "Max" },
      ],
      mailId: "mail",
    });
    expect(parseBillingEditPaymentInput({ id: "a", service: "openai-api", ...payment })).toMatchObject({ id: "a" });
    expect(parseBillingMailReference({ id: "mail", extra: 1 })).toEqual({ id: "mail" });
  });

  it.each([
    ["a day that does not exist", { ...payment, date: "2026-02-30" }],
    ["an amount that is no number", { ...payment, amountUsd: Number.NaN }],
    ["an amount that is too large", { ...payment, amountUsd: BILLING_LIMITS.amountUsd + 1 }],
    ["a note that is too long", { ...payment, note: "x".repeat(BILLING_LIMITS.note + 1) }],
  ])("refuses %s", (_name, row) => {
    expect(() => parseBillingAddPaymentsInput({ service: "claude", source: "typed", payments: [row] })).toThrow();
  });

  it("refuses a payment that says it is a receipt", () => {
    expect(() => parseBillingAddPaymentsInput({ service: "claude", source: "receipt", payments: [payment] })).toThrow(
      "source",
    );
  });

  it("accepts keys only for providers with an official report", () => {
    expect(parseBillingKeyInput({ provider: "claude-api", key: " key " })).toEqual({
      provider: "claude-api",
      key: "key",
    });
    expect(parseBillingKeyInput({ provider: "openai-api", key: null }).key).toBeNull();
    for (const input of [
      { provider: "gemini-api", key: "key" },
      { provider: "claude-api", key: " " },
      { provider: "claude-api", key: "x".repeat(BILLING_LIMITS.key + 1) },
    ])
      expect(() => parseBillingKeyInput(input)).toThrow();
  });

  it("checks balances, plans and bots", () => {
    expect(parseBillingBalanceInput({ provider: "gemini-api", balanceUsd: 4.2 }).balanceUsd).toBe(4.2);
    expect(() => parseBillingBalanceInput({ provider: "gemini-api", balanceUsd: -1 })).toThrow("amount");
    expect(parseBillingAgentsInput({ agentIds: ["a", "a", "b"] })).toEqual({ agentIds: ["a", "b"] });
    expect(() => parseBillingAgentsInput({ agentIds: [1] })).toThrow();
    const plan = { provider: "google", priceUsd: null, interval: "month", nextDate: null };
    expect(parseBillingPlanInput({ ...plan, name: " AI Ultra " }).name).toBe("AI Ultra");
    expect(parseBillingPlanInput({ ...plan, name: null }).name).toBeNull();
    expect(() => parseBillingPlanInput({ ...plan, name: " " })).toThrow("name");
  });
});
