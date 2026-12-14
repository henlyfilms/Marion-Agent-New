import { describe, expect, it } from "vitest";
import { GOOGLE_QUOTA_DETAILS, isAntigravityPlanLimit, providerResetDelayMs } from "./provider-diagnostics";

const GO_MAP_QUOTA =
  "Agent execution error: agent executor error: Error 429, Message: Quota exhausted for this model., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:42s] map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:cloudcode-pa.googleapis.com metadata:map[model:gemini-4-neon quotaResetDelay:1h0m0s] reason:QUOTA_EXHAUSTED]]";

const JSON_QUOTA = JSON.stringify({
  error: {
    code: 429,
    status: "RESOURCE_EXHAUSTED",
    details: [
      { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "42s" },
      {
        "@type": "type.googleapis.com/google.rpc.ErrorInfo",
        reason: "QUOTA_EXHAUSTED",
        metadata: { model: "gemini-4-neon", quotaResetDelay: "2h30m0s", quotaResetTimeStamp: "2026-12-14T09:43:51Z" },
      },
    ],
  },
});

const JSON_RATE_LIMIT = JSON.stringify({
  error: {
    code: 429,
    status: "RESOURCE_EXHAUSTED",
    details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "RATE_LIMIT_EXCEEDED" }],
  },
});

describe("Gemini quota detection", () => {
  it("confirms the Go map form of a spent quota", () => {
    expect(isAntigravityPlanLimit(GO_MAP_QUOTA)).toBe(true);
    expect(providerResetDelayMs(GO_MAP_QUOTA)).toBe(3_600_000);
  });

  it("confirms the JSON form of a spent quota and reads its reset delay", () => {
    expect(isAntigravityPlanLimit(JSON_QUOTA)).toBe(true);
    expect(providerResetDelayMs(JSON_QUOTA)).toBe(9_000_000);
  });

  it("keeps the JSON quota fields when it shortens the message", () => {
    const fields = Array.from(JSON_QUOTA.matchAll(GOOGLE_QUOTA_DETAILS), ([field]) => field);
    expect(isAntigravityPlanLimit(fields.join(" "))).toBe(true);
    expect(providerResetDelayMs(fields.join(" "))).toBe(9_000_000);
  });

  it("confirms the plan limit notice of the Gemini CLI", () => {
    expect(
      isAntigravityPlanLimit(
        "You have reached your current quota for this period. Your limit will reset in 3 hours, 35 minutes.",
      ),
    ).toBe(true);
  });

  it("does not confirm a rate limit or a generic error as a spent quota", () => {
    expect(isAntigravityPlanLimit(JSON_RATE_LIMIT)).toBe(false);
    expect(isAntigravityPlanLimit("Error 429: Too Many Requests")).toBe(false);
    expect(isAntigravityPlanLimit("RESOURCE_EXHAUSTED")).toBe(false);
    expect(isAntigravityPlanLimit("stream idle timeout (5m0s): context deadline exceeded")).toBe(false);
  });
});
