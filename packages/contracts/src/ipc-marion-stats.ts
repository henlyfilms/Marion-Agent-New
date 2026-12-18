import type { AgentAvatarShape } from "./agent-berry-avatar";
import type { AvatarColor } from "./ipc-agent-identity";

export const MARION_STATS_RANGES = ["7d", "30d", "all"] as const;
export type MarionStatsRange = (typeof MARION_STATS_RANGES)[number];

export const MARION_STATS_LIMITS = {
  agents: 500,
  days: 10 * 366,
  models: 8,
  folders: 5,
  dayProviders: 32,
  name: 200,
  path: 4096,
  timeZone: 100,
} as const;

export interface MarionStatsInput {
  range: MarionStatsRange;
  timeZone: string;
}

export interface MarionStatsTokens {
  input: number;
  output: number;
  total: number;
}

export interface MarionStatsDayProvider {
  provider: string;
  tokens: number;
}

export interface MarionStatsDay {
  date: string;
  messages: number;
  runs: number;
  tokens: number;
  providers: MarionStatsDayProvider[];
}

export interface MarionStatsAvatar {
  shape: AgentAvatarShape | null;
  color: AvatarColor | null;
  stemColor: AvatarColor | null;
  glow: boolean;
}

export interface MarionStatsAgent {
  key: string;
  agentId: string | null;
  name: string;
  label: string;
  avatar: MarionStatsAvatar | null;
  imported: boolean;
  chats: number;
  messages: number;
  totalMessages: number;
  runs: number;
  tokens: MarionStatsTokens;
  lastActiveAt: number | null;
}

export interface MarionStatsProvider {
  provider: string;
  runs: number;
  chatTurns: number;
  builderRuns: number;
  completed: number;
  failed: number;
  stopped: number;
  completionRate: number | null;
  tokens: MarionStatsTokens;
  durationMs: number;
}

export interface MarionStatsModel {
  provider: string;
  model: string;
  label: string;
  runs: number;
  tokens: MarionStatsTokens;
}

export interface MarionStatsFolder {
  path: string;
  name: string;
  runs: number;
  tokens: number;
}

export interface MarionStatsStreak {
  current: number;
  longest: number;
  activeDays: number;
  activeToday: boolean;
  lastActiveDate: string | null;
}

export interface MarionStatsSpend {
  apiCostUsd: number;
  subscriptionValueUsd: number;
  unknownCostUsd: number;
  estimatedCostUsd: number;
  freeTokens: number;
  cachedTokens: number;
  unpricedTokens: number;
}

export function emptyMarionStatsSpend(): MarionStatsSpend {
  return {
    apiCostUsd: 0,
    subscriptionValueUsd: 0,
    unknownCostUsd: 0,
    estimatedCostUsd: 0,
    freeTokens: 0,
    cachedTokens: 0,
    unpricedTokens: 0,
  };
}

export function addMarionStatsSpend(to: MarionStatsSpend, from: MarionStatsSpend): void {
  to.apiCostUsd += from.apiCostUsd;
  to.subscriptionValueUsd += from.subscriptionValueUsd;
  to.unknownCostUsd += from.unknownCostUsd;
  to.estimatedCostUsd += from.estimatedCostUsd;
  to.freeTokens += from.freeTokens;
  to.cachedTokens += from.cachedTokens;
  to.unpricedTokens += from.unpricedTokens;
}

export interface MarionStatsTotals {
  userMessages: number;
  totalMessages: number;
  chats: number;
  runs: number;
  completedRuns: number;
  tokens: MarionStatsTokens;
  agentTimeMs: number;
  activeDays: number;
  activeAgents: number;
  spend?: MarionStatsSpend | undefined;
}

export interface MarionStatsInsights {
  busiestWeekday: { day: number; count: number } | null;
  peakHour: { hour: number; count: number } | null;
  weekdayCounts: number[];
  hourCounts: number[];
  avgMessagesPerActiveDay: number;
  agentSuccessRate: number | null;
  topFolders: MarionStatsFolder[];
}

export interface MarionStatsSources {
  importedAt: string | null;
  importedMessages: number;
  importedRuns: number;
  localSince: string | null;
}

export interface MarionStatsSummary {
  range: MarionStatsRange;
  generatedAt: number;
  from: string;
  to: string;
  since: string | null;
  streak: MarionStatsStreak;
  totals: MarionStatsTotals;
  days: MarionStatsDay[];
  agents: MarionStatsAgent[];
  providers: MarionStatsProvider[];
  models: MarionStatsModel[];
  insights: MarionStatsInsights;
  sources: MarionStatsSources;
}

export const MARION_STATS_IMPORT_SOURCES = ["database", "export"] as const;
export type MarionStatsImportSource = (typeof MARION_STATS_IMPORT_SOURCES)[number];

export interface MarionStatsImportCounts {
  agents: number;
  messages: number;
  runs: number;
}

export interface MarionStatsImportResult {
  source: MarionStatsImportSource;
  fileName: string;
  exportedAt: string;
  read: MarionStatsImportCounts;
  added: MarionStatsImportCounts;
  linkedAgents: number;
  downloadFile: string | null;
}

export const MARION_STATS_ROLES = ["chat", "reporter", "builder"] as const;
export type MarionStatsRole = (typeof MARION_STATS_ROLES)[number];

export const MARION_STATS_WRAPPED_LIMITS = {
  rows: 50_000,
  agents: MARION_STATS_LIMITS.agents,
  days: MARION_STATS_LIMITS.days,
} as const;

export interface MarionStatsAgentInput extends MarionStatsInput {
  key: string;
}

export interface MarionStatsUse {
  turns: number;
  tokens: MarionStatsTokens;
  durationMs: number;
}

export interface MarionStatsAgentRole extends MarionStatsUse {
  role: MarionStatsRole;
}

export interface MarionStatsAgentProvider extends MarionStatsUse {
  provider: string;
}

export interface MarionStatsAgentModel extends MarionStatsUse {
  provider: string;
  model: string;
  label: string;
}

export interface MarionStatsAgentDetail {
  key: string;
  range: MarionStatsRange;
  from: string;
  to: string;
  generatedAt: number;
  turns: number;
  userMessages: number;
  totalMessages: number;
  tokens: MarionStatsTokens;
  durationMs: number;
  completed: number;
  finished: number;
  completionRate: number | null;
  skillLoads: number;
  activeDays: number;
  longestStreak: number;
  firstActiveAt: number | null;
  lastActiveAt: number | null;
  busiestWeekday: { day: number; count: number } | null;
  peakHour: { hour: number; count: number } | null;
  weekdayCounts: number[];
  hourCounts: number[];
  roles: MarionStatsAgentRole[];
  providers: MarionStatsAgentProvider[];
  models: MarionStatsAgentModel[];
  days: MarionStatsDay[];
}

export interface MarionStatsWrappedInput {
  from: string;
  to: string;
  timeZone: string;
}

export interface MarionStatsWrappedRow {
  date: string;
  agentKey: string;
  provider: string;
  model: string;
  role: MarionStatsRole;
  turns: number;
  messagesSent: number;
  tokens: MarionStatsTokens;
  durationMs: number;
  completed: number;
  failed: number;
  stopped: number;
  skillLoads: number;
}

export interface MarionStatsWrappedAgent {
  key: string;
  agentId: string | null;
  name: string;
  imported: boolean;
  activeDays: number;
  longestStreak: number;
}

export interface MarionStatsWrapped {
  from: string;
  to: string;
  timeZone: string;
  generatedAt: number;
  rows: MarionStatsWrappedRow[];
  truncated: boolean;
  agents: MarionStatsWrappedAgent[];
  hourCounts: number[];
  weekdayCounts: number[];
  streak: { current: number; longest: number; activeDays: number };
}
