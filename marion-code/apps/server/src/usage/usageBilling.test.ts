import { describe, expect, it } from "@effect/vitest";
import type { ServerProvider, UsageBucket, UsageSummary } from "@marion-code/contracts";
import * as Effect from "effect/Effect";

import {
  assumedBillingOfProviders,
  billedUsageSummary,
  readBilledUsageSummary,
} from "./usageBilling.ts";

type Billed = Pick<ServerProvider, "driver" | "enabled" | "auth">;

const provider = (driver: string, type?: string, enabled = true): Billed => ({
  driver: driver as Billed["driver"],
  enabled,
  auth: { status: "authenticated", ...(type === undefined ? {} : { type }) },
});

const bucket = (change: Partial<UsageBucket>): UsageBucket => ({
  day: "2026-12-20" as UsageBucket["day"],
  provider: "claude",
  model: "claude-opus-5-5",
  totals: {
    uncachedInputTokens: 10,
    cachedInputTokens: 0,
    cacheCreationTokens: 0,
    outputTokens: 5,
    reasoningTokens: 0,
  },
  costUsd: 2,
  cacheSavingsUsd: 0,
  costSource: "modelPriced",
  records: 1,
  unpricedRecords: 0,
  sessions: 1,
  billingKind: "unknown",
  ...change,
});

const summary = (buckets: UsageBucket[], revision = "abc"): UsageSummary =>
  ({ buckets, revision }) as unknown as UsageSummary;

describe("usage billing", () => {
  it("counts plan sign-ins as plan use and key sign-ins as API use", () => {
    expect(
      assumedBillingOfProviders([
        provider("claudeAgent", "Claude Max"),
        provider("codex", "apiKey"),
        provider("antigravity", "oauth-personal"),
      ]),
    ).toEqual({ claude: "subscription", codex: "api", antigravity: "subscription" });
  });

  it("keeps plan use when a plan sign-in stands beside a key, or when nothing is known", () => {
    expect(
      assumedBillingOfProviders([
        provider("claudeAgent", "apiKey"),
        provider("claudeAgent", "Claude Max"),
        provider("codex"),
        provider("antigravity", "gemini-api-key", false),
      ]),
    ).toEqual({ claude: "subscription", codex: "subscription", antigravity: "subscription" });
  });

  it("labels only the use with no known payer", () => {
    const labelled = billedUsageSummary(
      summary([
        bucket({}),
        bucket({ provider: "codex", model: "gpt-6.2-sol" }),
        bucket({ provider: "opencode", model: "openrouter/x", billingKind: "api" }),
        bucket({ provider: "opencode", model: "someone/else" }),
      ]),
      { claude: "subscription", codex: "api" },
    );
    expect(labelled.buckets.map((entry) => [entry.billingKind, entry.costUsd])).toEqual([
      ["subscription", 2],
      ["api", 2],
      ["api", 2],
      ["unknown", 2],
    ]);
  });

  it.effect("matches a revision only while the sign-in stays the same", () =>
    Effect.gen(function* () {
      const seen: Array<string | undefined> = [];
      const read = (input: { ifRevision?: string | undefined }) => {
        seen.push(input.ifRevision);
        return Effect.succeed(summary([bucket({})]));
      };
      const input = { sinceDay: "2026-12-01", untilDay: "2026-12-20", timeZone: "UTC" } as never;
      const plan = [provider("claudeAgent", "Claude Max")];
      const first = yield* readBilledUsageSummary(input, plan, read);
      const again = { ...(input as object), ifRevision: first.revision } as never;
      yield* readBilledUsageSummary(again, plan, read);
      yield* readBilledUsageSummary(again, [provider("claudeAgent", "apiKey")], read);
      expect(seen).toEqual([undefined, "abc", undefined]);
    }),
  );
});
