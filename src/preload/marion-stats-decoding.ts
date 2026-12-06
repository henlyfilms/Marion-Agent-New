import { isAgentAvatarShape } from "@marion/contracts/agent-berry-avatar";
import {
  isAvatarColor,
  MARION_STATS_IMPORT_SOURCES,
  MARION_STATS_LIMITS,
  MARION_STATS_RANGES,
  type MarionStatsAgent,
  type MarionStatsAvatar,
  type MarionStatsDay,
  type MarionStatsFolder,
  type MarionStatsImportCounts,
  type MarionStatsImportResult,
  type MarionStatsInsights,
  type MarionStatsModel,
  type MarionStatsProvider,
  type MarionStatsSources,
  type MarionStatsStreak,
  type MarionStatsSummary,
  type MarionStatsTokens,
  type MarionStatsTotals,
} from "@marion/contracts/ipc";
import { isBoolean, isDynamicRecord, isNumber, isOneOf, isString } from "@marion/contracts/runtime-values";

const KEY_LIMIT = 260;
const TEXT_LIMIT = 300;
const DATE_LIMIT = 64;

function invalid(): never {
  throw new Error("Invalid Marion stats data.");
}

function record(value: unknown) {
  if (!isDynamicRecord(value)) invalid();
  return value;
}

function text(value: unknown, limit = TEXT_LIMIT): string {
  if (!isString(value) || value.length > limit) invalid();
  return value;
}

function nullableText(value: unknown, limit = TEXT_LIMIT): string | null {
  return value === null ? null : text(value, limit);
}

function amount(value: unknown): number {
  if (!isNumber(value) || !Number.isFinite(value) || value < 0) invalid();
  return value;
}

function nullableAmount(value: unknown): number | null {
  return value === null ? null : amount(value);
}

function ratio(value: unknown): number | null {
  const decoded = nullableAmount(value);
  if (decoded !== null && decoded > 1) invalid();
  return decoded;
}

function list<A>(value: unknown, limit: number, decode: (entry: unknown) => A): A[] {
  if (!Array.isArray(value) || value.length > limit) invalid();
  return value.map(decode);
}

function bool(value: unknown): boolean {
  if (!isBoolean(value)) invalid();
  return value;
}

function decodeTokens(value: unknown): MarionStatsTokens {
  const row = record(value);
  return { input: amount(row.input), output: amount(row.output), total: amount(row.total) };
}

function decodeDay(value: unknown): MarionStatsDay {
  const row = record(value);
  return {
    date: text(row.date, DATE_LIMIT),
    messages: amount(row.messages),
    runs: amount(row.runs),
    tokens: amount(row.tokens),
  };
}

function decodeAvatar(value: unknown): MarionStatsAvatar | null {
  if (value === null) return null;
  const row = record(value);
  if (row.shape !== null && !isAgentAvatarShape(row.shape)) invalid();
  if (row.color !== null && !isAvatarColor(row.color)) invalid();
  if (row.stemColor !== null && !isAvatarColor(row.stemColor)) invalid();
  return { shape: row.shape, color: row.color, stemColor: row.stemColor, glow: bool(row.glow) };
}

function decodeAgent(value: unknown): MarionStatsAgent {
  const row = record(value);
  return {
    key: text(row.key, KEY_LIMIT),
    agentId: nullableText(row.agentId, KEY_LIMIT),
    name: text(row.name),
    label: text(row.label),
    avatar: decodeAvatar(row.avatar),
    imported: bool(row.imported),
    chats: amount(row.chats),
    messages: amount(row.messages),
    totalMessages: amount(row.totalMessages),
    runs: amount(row.runs),
    tokens: decodeTokens(row.tokens),
    lastActiveAt: nullableAmount(row.lastActiveAt),
  };
}

function decodeProvider(value: unknown): MarionStatsProvider {
  const row = record(value);
  return {
    provider: text(row.provider),
    runs: amount(row.runs),
    chatTurns: amount(row.chatTurns),
    builderRuns: amount(row.builderRuns),
    completed: amount(row.completed),
    failed: amount(row.failed),
    stopped: amount(row.stopped),
    completionRate: ratio(row.completionRate),
    tokens: decodeTokens(row.tokens),
    durationMs: amount(row.durationMs),
  };
}

function decodeModel(value: unknown): MarionStatsModel {
  const row = record(value);
  return {
    provider: text(row.provider),
    model: text(row.model),
    label: text(row.label),
    runs: amount(row.runs),
    tokens: decodeTokens(row.tokens),
  };
}

function decodeFolder(value: unknown): MarionStatsFolder {
  const row = record(value);
  return {
    path: text(row.path, MARION_STATS_LIMITS.path),
    name: text(row.name),
    runs: amount(row.runs),
    tokens: amount(row.tokens),
  };
}

function decodeStreak(value: unknown): MarionStatsStreak {
  const row = record(value);
  return {
    current: amount(row.current),
    longest: amount(row.longest),
    activeDays: amount(row.activeDays),
    activeToday: bool(row.activeToday),
    lastActiveDate: nullableText(row.lastActiveDate, DATE_LIMIT),
  };
}

function decodeTotals(value: unknown): MarionStatsTotals {
  const row = record(value);
  return {
    userMessages: amount(row.userMessages),
    totalMessages: amount(row.totalMessages),
    chats: amount(row.chats),
    runs: amount(row.runs),
    completedRuns: amount(row.completedRuns),
    tokens: decodeTokens(row.tokens),
    agentTimeMs: amount(row.agentTimeMs),
    activeDays: amount(row.activeDays),
    activeAgents: amount(row.activeAgents),
  };
}

function decodePeak(value: unknown, key: "day" | "hour"): { count: number; value: number } | null {
  if (value === null) return null;
  const row = record(value);
  return { value: amount(row[key]), count: amount(row.count) };
}

function decodeInsights(value: unknown): MarionStatsInsights {
  const row = record(value);
  const weekday = decodePeak(row.busiestWeekday, "day");
  const hour = decodePeak(row.peakHour, "hour");
  return {
    busiestWeekday: weekday && { day: weekday.value, count: weekday.count },
    peakHour: hour && { hour: hour.value, count: hour.count },
    weekdayCounts: list(row.weekdayCounts, 7, amount),
    hourCounts: list(row.hourCounts, 24, amount),
    avgMessagesPerActiveDay: amount(row.avgMessagesPerActiveDay),
    agentSuccessRate: ratio(row.agentSuccessRate),
    topFolders: list(row.topFolders, MARION_STATS_LIMITS.folders, decodeFolder),
  };
}

function decodeSources(value: unknown): MarionStatsSources {
  const row = record(value);
  return {
    importedAt: nullableText(row.importedAt, DATE_LIMIT),
    importedMessages: amount(row.importedMessages),
    importedRuns: amount(row.importedRuns),
    localSince: nullableText(row.localSince, DATE_LIMIT),
  };
}

export function decodeMarionStatsSummary(value: unknown): MarionStatsSummary {
  const row = record(value);
  if (!isOneOf(MARION_STATS_RANGES, row.range)) invalid();
  return {
    range: row.range,
    generatedAt: amount(row.generatedAt),
    from: text(row.from, DATE_LIMIT),
    to: text(row.to, DATE_LIMIT),
    since: nullableText(row.since, DATE_LIMIT),
    streak: decodeStreak(row.streak),
    totals: decodeTotals(row.totals),
    days: list(row.days, MARION_STATS_LIMITS.days, decodeDay),
    agents: list(row.agents, MARION_STATS_LIMITS.agents, decodeAgent),
    providers: list(row.providers, MARION_STATS_LIMITS.agents, decodeProvider),
    models: list(row.models, MARION_STATS_LIMITS.models, decodeModel),
    insights: decodeInsights(row.insights),
    sources: decodeSources(row.sources),
  };
}

function decodeCounts(value: unknown): MarionStatsImportCounts {
  const row = record(value);
  return { agents: amount(row.agents), messages: amount(row.messages), runs: amount(row.runs) };
}

function decodeImportResult(value: unknown): MarionStatsImportResult {
  const row = record(value);
  if (!isOneOf(MARION_STATS_IMPORT_SOURCES, row.source)) invalid();
  return {
    source: row.source,
    fileName: text(row.fileName),
    exportedAt: text(row.exportedAt, DATE_LIMIT),
    read: decodeCounts(row.read),
    added: decodeCounts(row.added),
    linkedAgents: amount(row.linkedAgents),
    downloadFile: nullableText(row.downloadFile, MARION_STATS_LIMITS.path),
  };
}

export function decodeMarionStatsImportResult(value: unknown): MarionStatsImportResult | null {
  return value === null ? null : decodeImportResult(value);
}
