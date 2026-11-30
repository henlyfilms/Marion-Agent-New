import { Schema } from "effect";

export const MARION_STATS_EXPORT_FORMAT = "marion-agent-stats";
export const MARION_STATS_EXPORT_VERSION = 1;
export const MARION_STATS_MESSAGE_KINDS = ["sent", "reply", "other"] as const;
export const MARION_STATS_AGENT_KINDS = ["agent", "room"] as const;

const ID_LIMIT = 200;
const TEXT_LIMIT = 300;
const PATH_LIMIT = 4096;
const USAGE_LIMIT = 32;
const ROW_LIMIT = 2_000_000;
const AGENT_LIMIT = 5_000;

const Id = Schema.String.check(Schema.isBetweenLength(1, ID_LIMIT));
const Text = Schema.String.check(Schema.isMaxLength(TEXT_LIMIT));
const NullableText = Schema.NullOr(Text);
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Time = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const MarionStatsExportUsage = Schema.Struct({
  provider: Text,
  model: Text,
  label: Text,
  input: Count,
  output: Count,
});
export type MarionStatsExportUsage = typeof MarionStatsExportUsage.Type;

export const MarionStatsExportAgent = Schema.Struct({
  id: Id,
  name: Text,
  label: Text,
  kind: Schema.Literals(MARION_STATS_AGENT_KINDS),
  avatar: Schema.Struct({
    shape: NullableText,
    color: NullableText,
    stemColor: NullableText,
    glow: Schema.Boolean,
  }),
});
export type MarionStatsExportAgent = typeof MarionStatsExportAgent.Type;

export const MarionStatsExportMessage = Schema.Struct({
  agentId: Id,
  chat: Count,
  seq: Count,
  at: Time,
  kind: Schema.Literals(MARION_STATS_MESSAGE_KINDS),
  usage: Schema.Array(MarionStatsExportUsage).check(Schema.isMaxLength(USAGE_LIMIT)),
});
export type MarionStatsExportMessage = typeof MarionStatsExportMessage.Type;

export const MarionStatsExportRun = Schema.Struct({
  id: Id,
  agentId: Id,
  provider: Text,
  kind: Text,
  status: Text,
  folderPath: Schema.NullOr(Schema.String.check(Schema.isMaxLength(PATH_LIMIT))),
  folderLabel: NullableText,
  model: NullableText,
  modelLabel: NullableText,
  tokensIn: Count,
  tokensOut: Count,
  startedAt: Time,
  endedAt: Schema.NullOr(Time),
  durationMs: Count,
});
export type MarionStatsExportRun = typeof MarionStatsExportRun.Type;

export const MarionStatsExport = Schema.Struct({
  format: Schema.Literal(MARION_STATS_EXPORT_FORMAT),
  version: Schema.Literal(MARION_STATS_EXPORT_VERSION),
  exportedAt: Schema.String.check(Schema.isMaxLength(64)),
  agents: Schema.Array(MarionStatsExportAgent).check(Schema.isMaxLength(AGENT_LIMIT)),
  messages: Schema.Array(MarionStatsExportMessage).check(Schema.isMaxLength(ROW_LIMIT)),
  runs: Schema.Array(MarionStatsExportRun).check(Schema.isMaxLength(ROW_LIMIT)),
});
export type MarionStatsExport = typeof MarionStatsExport.Type;

export const decodeMarionStatsExport = Schema.decodeUnknownEffect(MarionStatsExport, { onExcessProperty: "ignore" });

export const MARION_STATS_EXPORT_FILE_LIMIT_BYTES = 256 * 1024 * 1024;
