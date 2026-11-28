export const MARION_IMPORT_FILE_LIMIT_BYTES = 5 * 1024 * 1024;

export const MARION_IMPORT_LIMITS = {
  agents: 200,
  changes: 200,
  warnings: 300,
  text: 400,
  name: 200,
} as const;

export const MARION_IMPORT_NORMALIZATIONS = [
  "medium-effort",
  "short-names",
  "label-from-name",
  "disable-past-one-time-routines",
  "disable-old-path-routines",
] as const;
export type MarionImportNormalizationId = (typeof MARION_IMPORT_NORMALIZATIONS)[number];

export const MARION_IMPORT_ACTIONS = ["create", "update", "skip"] as const;
export type MarionImportAction = (typeof MARION_IMPORT_ACTIONS)[number];

export interface MarionImportChange {
  subject: string;
  from: string;
  to: string;
}

export interface MarionImportNormalization {
  id: MarionImportNormalizationId;
  changes: MarionImportChange[];
}

export interface MarionImportAgentPreview {
  sourceId: string;
  name: string;
  action: MarionImportAction;
  memories: number;
  skills: number;
  routines: number;
  duplicates: number;
}

export interface MarionImportCounts {
  create: number;
  update: number;
  skip: number;
}

export interface MarionImportPreview {
  token: string;
  fileName: string;
  exportedAt: string | null;
  agents: MarionImportAgentPreview[];
  universalMemories: number;
  universalSkills: number;
  archivedAgents: number;
  counts: MarionImportCounts;
  normalizations: MarionImportNormalization[];
  warnings: string[];
  reportFile: string;
}

export interface ApplyMarionImportInput {
  token: string;
  normalizations: MarionImportNormalizationId[];
}

export const MARION_IMPORT_STATUSES = ["done", "stopped"] as const;
export type MarionImportStatus = (typeof MARION_IMPORT_STATUSES)[number];

export interface MarionImportResult {
  status: MarionImportStatus;
  counts: MarionImportCounts;
  warnings: string[];
  failure: string | null;
  reportFile: string;
}
