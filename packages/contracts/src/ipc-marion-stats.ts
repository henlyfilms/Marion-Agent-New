import type { AgentAvatarShape } from "./agent-berry-avatar";
import type { AvatarColor } from "./ipc-agent-identity";

export const MARION_STATS_RANGES = ["7d", "30d", "all"] as const;
export type MarionStatsRange = (typeof MARION_STATS_RANGES)[number];

export const MARION_STATS_LIMITS = {
  agents: 500,
  days: 10 * 366,
  models: 8,
  folders: 5,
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

export interface MarionStatsDay {
  date: string;
  messages: number;
  runs: number;
  tokens: number;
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
