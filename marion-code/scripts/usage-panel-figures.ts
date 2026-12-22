import {
  EnvironmentId,
  USAGE_CONTRACT_VERSION,
  UsageBillingKind,
  type UsageBucket,
  UsageDay,
  UsageProviderKind,
  type UsageSummary,
} from "@marion-code/contracts";
import { mergeUsage, usagePanelTotalsOfMerged } from "@marion-code/shared/usageMerge";
import { usagePanelFigures } from "@marion-code/shared/usagePanel";
import * as Schema from "effect/Schema";
import {
  assumedBillingOfProviders,
  billedUsageSummary,
} from "../apps/server/src/usage/usageBilling.ts";

const Row = Schema.Struct({
  day: Schema.String,
  at: Schema.String,
  provider: UsageProviderKind,
  model: Schema.String,
  billing: UsageBillingKind,
  cost: Schema.NullOr(Schema.Number),
  tokens: Schema.Struct({
    uncachedInput: Schema.Number,
    cachedInput: Schema.Number,
    cacheCreation: Schema.Number,
    output: Schema.Number,
  }),
});
type Row = typeof Row.Type;

const Query = Schema.Struct({
  since: Schema.String,
  until: Schema.String,
  sinceTime: Schema.optional(Schema.String),
  hidden: Schema.Array(Schema.String),
});
type Query = typeof Query.Type;

const Input = Schema.Struct({
  readAt: Schema.String,
  rows: Schema.Array(Row),
  queries: Schema.Array(Query),
});

function summary(rows: readonly Row[], query: Query, readAt: string): UsageSummary {
  const buckets = new Map<string, UsageBucket>();
  for (const row of rows) {
    if (row.day < query.since || row.day > query.until || query.hidden.includes(row.provider))
      continue;
    if (query.sinceTime !== undefined && row.at < query.sinceTime) continue;
    const hourStart =
      query.sinceTime === undefined ? undefined : `${row.at.slice(0, 13)}:00:00.000Z`;
    const key = `${row.day}\n${hourStart ?? ""}\n${row.provider}\n${row.model}\n${row.billing}`;
    const before = buckets.get(key);
    const tokens = row.tokens;
    const total = tokens.uncachedInput + tokens.cachedInput + tokens.cacheCreation + tokens.output;
    const unpriced = row.cost === null;
    buckets.set(key, {
      day: UsageDay.make(row.day),
      ...(hourStart === undefined ? {} : { hourStart }),
      provider: row.provider,
      model: row.model,
      totals: {
        uncachedInputTokens: (before?.totals.uncachedInputTokens ?? 0) + tokens.uncachedInput,
        cachedInputTokens: (before?.totals.cachedInputTokens ?? 0) + tokens.cachedInput,
        cacheCreationTokens: (before?.totals.cacheCreationTokens ?? 0) + tokens.cacheCreation,
        outputTokens: (before?.totals.outputTokens ?? 0) + tokens.output,
        reasoningTokens: 0,
      },
      costUsd: (before?.costUsd ?? 0) + (row.cost ?? 0),
      cacheSavingsUsd: 0,
      costSource: unpriced ? "unpriced" : "modelPriced",
      records: (before?.records ?? 0) + 1,
      unpricedRecords: (before?.unpricedRecords ?? 0) + (unpriced ? 1 : 0),
      unpricedTokens: (before?.unpricedTokens ?? 0) + (unpriced ? total : 0),
      sessions: (before?.sessions ?? 0) + 1,
      billingKind: row.billing,
    });
  }
  const providers = [...new Set(rows.map((row) => row.provider))];
  return {
    contractVersion: USAGE_CONTRACT_VERSION,
    readAt,
    timeZone: "UTC",
    sinceDay: UsageDay.make(query.since),
    untilDay: UsageDay.make(query.until),
    buckets: [...buckets.values()],
    sources: providers.map((provider) => ({
      fingerprint: {
        hostId: "e2e",
        provider,
        resolvedHomePath: `/e2e/${provider}`,
        volumeId: "e2e",
      },
      status: "ok" as const,
      scannedFiles: 1,
      skippedFiles: 0,
      malformedRecords: 0,
      distinctSessions: 1,
      message: null,
    })),
    pricing: { status: "fresh", source: "litellm", fetchedAt: null, knownModels: 1 },
    scanDurationMs: 1,
  };
}

const raw = process.argv[2];
if (raw === undefined) throw new Error("Give the input as JSON.");
const input = Schema.decodeUnknownSync(Input)(JSON.parse(raw));
const figures = input.queries.map((query) =>
  usagePanelFigures(
    usagePanelTotalsOfMerged(
      mergeUsage(
        [
          {
            environmentId: EnvironmentId.make("e2e"),
            label: "e2e",
            summary: billedUsageSummary(
              summary(input.rows, query, input.readAt),
              assumedBillingOfProviders([]),
            ),
          },
        ],
        USAGE_CONTRACT_VERSION,
      ),
    ),
  ),
);
process.stdout.write(`${JSON.stringify(figures)}\n`);
