import {
  isLearningScope,
  LEARN_FROM_CHAT_RESULTS,
  LEARNING_AGENT_LIST_LIMIT,
  LEARNING_DROP_REASONS,
  LEARNING_ENTITY_KINDS,
  LEARNING_HISTORY_LIMIT,
  LEARNING_INSTRUCTION_SPLIT_LIMIT,
  LEARNING_LIVING_FILES,
  LEARNING_OPERATIONS,
  LEARNING_REFUSALS,
  LEARNING_REGRESSION_LIMIT,
  LEARNING_TARGETS,
  LEARNING_TEXT_LIMIT,
  LEARNING_UNSPLIT_REASONS,
  type LearnFromChatResult,
  type LearningDroppedChange,
  type LearningInstructionSplit,
  type LearningOverview,
  type LearningRegression,
  type LearningResult,
  type LearningRevision,
  type LearningSettings,
  type LearningUnsplitInstructions,
} from "@marion/contracts/ipc";
import { isDynamicRecord, isNumber, isOneOf, isString } from "@marion/contracts/runtime-values";

const ID_LIMIT = 200;
const TIME_LIMIT = 64;
const SKILL_TEXT_LIMIT = 13_000;
const PATH_LIMIT = 4_096;

function invalid(): never {
  throw new Error("Invalid learning data.");
}

function text(value: unknown, limit: number): string {
  if (!isString(value) || value.length > limit) invalid();
  return value;
}

function nullableText(value: unknown, limit: number): string | null {
  return value === null ? null : text(value, limit);
}

function list<A>(value: unknown, limit: number, decode: (entry: unknown) => A): A[] {
  if (!Array.isArray(value) || value.length > limit) invalid();
  return value.map(decode);
}

function count(value: unknown): number {
  if (!isNumber(value) || !Number.isInteger(value) || value < 0 || value > 1_000_000) invalid();
  return value;
}

function oneOf<const T extends string>(values: readonly T[], value: unknown): T {
  if (!isOneOf(values, value)) invalid();
  return value;
}

function scope(value: unknown) {
  if (!isLearningScope(value)) invalid();
  return value;
}

function decodeDropped(value: unknown): LearningDroppedChange {
  if (!isDynamicRecord(value)) invalid();
  return {
    proposalId: text(value.proposalId, ID_LIMIT),
    scope: scope(value.scope),
    target: oneOf(LEARNING_TARGETS, value.target),
    operation: oneOf(LEARNING_OPERATIONS, value.operation),
    text: text(value.text, LEARNING_TEXT_LIMIT),
    reason: oneOf(LEARNING_DROP_REASONS, value.reason),
    droppedAt: text(value.droppedAt, TIME_LIMIT),
  };
}

function decodeUnsplit(value: unknown): LearningUnsplitInstructions {
  if (!isDynamicRecord(value)) invalid();
  return { agentId: text(value.agentId, ID_LIMIT), reason: oneOf(LEARNING_UNSPLIT_REASONS, value.reason) };
}

function decodeRevision(value: unknown): LearningRevision {
  if (!isDynamicRecord(value)) invalid();
  return {
    id: text(value.id, ID_LIMIT),
    proposalId: text(value.proposalId, ID_LIMIT),
    batchId: text(value.batchId, ID_LIMIT),
    scope: scope(value.scope),
    target: oneOf(LEARNING_TARGETS, value.target),
    operation: oneOf(LEARNING_OPERATIONS, value.operation),
    entityKind: oneOf(LEARNING_ENTITY_KINDS, value.entityKind),
    entityId: text(value.entityId, ID_LIMIT),
    beforeText: nullableText(value.beforeText, SKILL_TEXT_LIMIT),
    afterText: nullableText(value.afterText, SKILL_TEXT_LIMIT),
    appliedAt: text(value.appliedAt, TIME_LIMIT),
    rolledBackAt: nullableText(value.rolledBackAt, TIME_LIMIT),
  };
}

function decodeInstructionSplit(value: unknown): LearningInstructionSplit {
  if (!isDynamicRecord(value)) invalid();
  const livingFiles = (entry: unknown) =>
    list(entry, LEARNING_LIVING_FILES.length, (file) => oneOf(LEARNING_LIVING_FILES, file));
  return {
    agentId: text(value.agentId, ID_LIMIT),
    splitAt: text(value.splitAt, TIME_LIMIT),
    files: livingFiles(value.files),
    restoredAt: nullableText(value.restoredAt, TIME_LIMIT),
    keptEdited: livingFiles(value.keptEdited),
    editedCopy: nullableText(value.editedCopy, PATH_LIMIT),
  };
}

function decodeRegression(value: unknown): LearningRegression {
  if (!isDynamicRecord(value) || typeof value.reverted !== "boolean") invalid();
  return {
    proposalId: text(value.proposalId, ID_LIMIT),
    scope: scope(value.scope),
    target: oneOf(LEARNING_TARGETS, value.target),
    operation: oneOf(LEARNING_OPERATIONS, value.operation),
    beforeText: nullableText(value.beforeText, SKILL_TEXT_LIMIT),
    afterText: nullableText(value.afterText, SKILL_TEXT_LIMIT),
    beforeTurns: count(value.beforeTurns),
    beforeFailures: count(value.beforeFailures),
    afterTurns: count(value.afterTurns),
    afterFailures: count(value.afterFailures),
    reverted: value.reverted,
    checkedAt: text(value.checkedAt, TIME_LIMIT),
  };
}

export function decodeLearningSettings(value: unknown): LearningSettings {
  if (
    !isDynamicRecord(value) ||
    typeof value.enabled !== "boolean" ||
    typeof value.consolidation !== "boolean" ||
    typeof value.learnEveryTurn !== "boolean"
  )
    invalid();
  return {
    enabled: value.enabled,
    consolidation: value.consolidation,
    learnEveryTurn: value.learnEveryTurn,
    agentsOff: list(value.agentsOff, LEARNING_AGENT_LIST_LIMIT, (entry) => text(entry, ID_LIMIT)),
  };
}

export function decodeLearningOverview(value: unknown): LearningOverview | null {
  if (value === null) return null;
  if (!isDynamicRecord(value)) invalid();
  return {
    settings: decodeLearningSettings(value.settings),
    history: list(value.history, LEARNING_HISTORY_LIMIT, decodeRevision),
    dropped: list(value.dropped, LEARNING_HISTORY_LIMIT, decodeDropped),
    instructionSplits: list(value.instructionSplits, LEARNING_INSTRUCTION_SPLIT_LIMIT, decodeInstructionSplit),
    unsplitInstructions: list(value.unsplitInstructions, LEARNING_INSTRUCTION_SPLIT_LIMIT, decodeUnsplit),
    regressions: list(value.regressions, LEARNING_REGRESSION_LIMIT, decodeRegression),
  };
}

export function decodeLearningResult(value: unknown): LearningResult {
  if (!isDynamicRecord(value)) invalid();
  if (value.ok === true) return { ok: true };
  if (value.ok !== false) invalid();
  return { ok: false, reason: oneOf(LEARNING_REFUSALS, value.reason) };
}

export function decodeLearnFromChatResult(value: unknown): LearnFromChatResult {
  return oneOf(LEARN_FROM_CHAT_RESULTS, value);
}
