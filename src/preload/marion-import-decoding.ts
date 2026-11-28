import {
  MARION_IMPORT_ACTIONS,
  MARION_IMPORT_LIMITS,
  MARION_IMPORT_NORMALIZATIONS,
  MARION_IMPORT_STATUSES,
  type MarionImportAgentPreview,
  type MarionImportChange,
  type MarionImportCounts,
  type MarionImportNormalization,
  type MarionImportPreview,
  type MarionImportResult,
} from "@openbot/contracts/ipc";
import { isDynamicRecord, isNumber, isOneOf, isString } from "@openbot/contracts/runtime-values";

const ID_LIMIT = 200;
const COUNT_LIMIT = 1_000_000;

function invalid(): never {
  throw new Error("Invalid Marion import data.");
}

function text(value: unknown, limit: number = MARION_IMPORT_LIMITS.name): string {
  if (!isString(value) || value.length > limit) invalid();
  return value;
}

function count(value: unknown): number {
  if (!isNumber(value) || !Number.isInteger(value) || value < 0 || value > COUNT_LIMIT) invalid();
  return value;
}

function list<A>(value: unknown, limit: number, decode: (entry: unknown) => A): A[] {
  if (!Array.isArray(value) || value.length > limit) invalid();
  return value.map(decode);
}

function decodeCounts(value: unknown): MarionImportCounts {
  if (!isDynamicRecord(value)) invalid();
  return { create: count(value.create), update: count(value.update), skip: count(value.skip) };
}

function decodeAgent(value: unknown): MarionImportAgentPreview {
  if (!isDynamicRecord(value) || !isOneOf(MARION_IMPORT_ACTIONS, value.action)) invalid();
  return {
    sourceId: text(value.sourceId, ID_LIMIT),
    name: text(value.name),
    action: value.action,
    memories: count(value.memories),
    skills: count(value.skills),
    routines: count(value.routines),
    duplicates: count(value.duplicates),
  };
}

function decodeChange(value: unknown): MarionImportChange {
  if (!isDynamicRecord(value)) invalid();
  return { subject: text(value.subject), from: text(value.from), to: text(value.to) };
}

function decodeNormalization(value: unknown): MarionImportNormalization {
  if (!isDynamicRecord(value) || !isOneOf(MARION_IMPORT_NORMALIZATIONS, value.id)) invalid();
  return { id: value.id, changes: list(value.changes, MARION_IMPORT_LIMITS.changes, decodeChange) };
}

function warnings(value: unknown): string[] {
  return list(value, MARION_IMPORT_LIMITS.warnings, (entry) => text(entry, MARION_IMPORT_LIMITS.text));
}

export function decodeMarionImportPreview(value: unknown): MarionImportPreview | null {
  if (value === null) return null;
  if (!isDynamicRecord(value)) invalid();
  const normalizations = list(value.normalizations, MARION_IMPORT_NORMALIZATIONS.length, decodeNormalization);
  if (new Set(normalizations.map((entry) => entry.id)).size !== normalizations.length) invalid();
  return {
    token: text(value.token, ID_LIMIT),
    fileName: text(value.fileName),
    exportedAt: value.exportedAt === null ? null : text(value.exportedAt, 64),
    agents: list(value.agents, MARION_IMPORT_LIMITS.agents, decodeAgent),
    universalMemories: count(value.universalMemories),
    universalSkills: count(value.universalSkills),
    archivedAgents: count(value.archivedAgents),
    counts: decodeCounts(value.counts),
    normalizations,
    warnings: warnings(value.warnings),
    reportFile: text(value.reportFile),
  };
}

export function decodeMarionImportResult(value: unknown): MarionImportResult {
  if (!isDynamicRecord(value) || !isOneOf(MARION_IMPORT_STATUSES, value.status)) invalid();
  return {
    status: value.status,
    counts: decodeCounts(value.counts),
    warnings: warnings(value.warnings),
    failure: value.failure === null ? null : text(value.failure, MARION_IMPORT_LIMITS.text),
    reportFile: text(value.reportFile),
  };
}
