import type {
  ServerProvider,
  UsageReadError,
  UsageSummary,
  UsageSummaryInput,
} from "@marion-code/contracts";
import { chargedUsageBucket } from "@marion-code/shared/usageMerge";
import {
  type AssumedUsageBilling,
  assumedUsageBillingKind,
} from "@marion-code/shared/usagePricing";
import * as Effect from "effect/Effect";

const PLAN_USAGE_PROVIDERS: ReadonlyMap<string, string> = new Map([
  ["claudeAgent", "claude"],
  ["codex", "codex"],
  ["antigravity", "antigravity"],
]);

const PAY_PER_USE_AUTH_TYPES: ReadonlySet<string> = new Set([
  "apiKey",
  "bedrock",
  "mantle",
  "vertex",
  "foundry",
  "anthropicAws",
  "anthropicGoogleCloud",
  "gateway",
  "otherCloud",
  "customEndpoint",
  "amazonBedrock",
  "gemini-api-key",
  "agent-platform",
]);

const REVISION_SEPARATOR = "~";

type BilledProvider = Pick<ServerProvider, "driver" | "enabled" | "auth">;

export function assumedBillingOfProviders(
  providers: readonly BilledProvider[],
): AssumedUsageBilling {
  return Object.fromEntries(
    [...PLAN_USAGE_PROVIDERS].map(([driver, provider]) => {
      const types = providers
        .filter((candidate) => candidate.driver === driver && candidate.enabled)
        .flatMap((candidate) => (candidate.auth.type === undefined ? [] : [candidate.auth.type]));
      const paysPerUse =
        types.length > 0 && types.every((type) => PAY_PER_USE_AUTH_TYPES.has(type));
      return [provider, paysPerUse ? "api" : "subscription"];
    }),
  );
}

export function billedUsageSummary(
  summary: UsageSummary,
  assumed: AssumedUsageBilling,
): UsageSummary {
  return {
    ...summary,
    buckets: summary.buckets.map((bucket) =>
      bucket.billingKind !== undefined && bucket.billingKind !== "unknown"
        ? bucket
        : chargedUsageBucket({
            ...bucket,
            billingKind: assumedUsageBillingKind(bucket.provider, bucket.model, assumed),
          }),
    ),
    ...(summary.revision === undefined
      ? {}
      : { revision: `${summary.revision}${revisionTag(assumed)}` }),
  };
}

export const readBilledUsageSummary = Effect.fn("readBilledUsageSummary")(function* <R>(
  input: UsageSummaryInput,
  providers: readonly BilledProvider[],
  read: (input: UsageSummaryInput) => Effect.Effect<UsageSummary, UsageReadError, R>,
) {
  const assumed = assumedBillingOfProviders(providers);
  const { ifRevision, ...rest } = input;
  const tag = revisionTag(assumed);
  const summary = yield* read(
    ifRevision?.endsWith(tag) === true
      ? { ...rest, ifRevision: ifRevision.slice(0, -tag.length) }
      : rest,
  );
  return billedUsageSummary(summary, assumed);
});

function revisionTag(assumed: AssumedUsageBilling): string {
  return `${REVISION_SEPARATOR}${Object.entries(assumed)
    .map(([provider, kind]) => `${provider}=${kind}`)
    .sort()
    .join(",")}`;
}
