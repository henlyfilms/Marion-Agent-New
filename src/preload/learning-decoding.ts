import {
  isLearningScope,
  LEARN_FROM_CHAT_RESULTS,
  LEARNING_AGENT_LIST_LIMIT,
  LEARNING_DURABILITIES,
  LEARNING_ENTITY_KINDS,
  LEARNING_EVIDENCE_LIMIT,
  LEARNING_HISTORY_LIMIT,
  LEARNING_INSTRUCTION_SPLIT_LIMIT,
  LEARNING_LIST_LIMIT,
  LEARNING_LIVING_FILES,
  LEARNING_OPERATIONS,
  LEARNING_REASON_LIMIT,
  LEARNING_REFUSALS,
  LEARNING_REGRESSION_LIMIT,
  LEARNING_SIGNALS,
  LEARNING_STATUSES,
  LEARNING_TARGETS,
  LEARNING_TEXT_LIMIT,
  type LearnFromChatResult,
  type LearningChange,
  type LearningEvidence,
  type LearningInstructionSplit,
  type LearningOverview,
  type LearningProposal,
  type LearningRegression,
  type LearningResult,
  type LearningRevision,
  type LearningSettings,
} from "@marion/contracts/ipc";
import { isDynamicRecord, isNumber, isOneOf, isString } from "@marion/contracts/runtime-values";

const ID_LIMIT = 200;
const TIME_LIMIT = 64;
const RELATED_LIMIT = 20;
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

function decodeEvidence(value: unknown): LearningEvidence {
  if (!isDynamicRecord(value)) invalid();
  return {
    agentId: text(value.agentId, ID_LIMIT),
    threadId: nullableText(value.threadId, ID_LIMIT),
    messageId: text(value.messageId, ID_LIMIT),
  };
}

function scope(value: unknown) {
  if (!isLearningScope(value)) invalid();
  return value;
}

function decodeProposal(value: unknown): LearningProposal {
  if (!isDynamicRecord(value)) invalid();
  const confidence = count(value.confidence);
  if (confidence > 100) invalid();
  return {
    id: text(value.id, ID_LIMIT),
    batchId: text(value.batchId, ID_LIMIT),
    scope: scope(value.scope),
    target: oneOf(LEARNING_TARGETS, value.target),
    operation: oneOf(LEARNING_OPERATIONS, value.operation),
    targetId: nullableText(value.targetId, ID_LIMIT),
    text: text(value.text, LEARNING_TEXT_LIMIT),
    beforeText: nullableText(value.beforeText, SKILL_TEXT_LIMIT),
    reason: text(value.reason, LEARNING_REASON_LIMIT),
    evidence: list(value.evidence, LEARNING_EVIDENCE_LIMIT, decodeEvidence),
    relatedIds: list(value.relatedIds, RELATED_LIMIT, (entry) => text(entry, ID_LIMIT)),
    signal: oneOf(LEARNING_SIGNALS, value.signal),
    durability: oneOf(LEARNING_DURABILITIES, value.durability),
    confidence,
    status: oneOf(LEARNING_STATUSES, value.status),
    createdAt: text(value.createdAt, TIME_LIMIT),
    decidedAt: nullableText(value.decidedAt, TIME_LIMIT),
  };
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
    typeof value.autoSaveMemories !== "boolean" ||
    (value.learnEveryTurn !== undefined && typeof value.learnEveryTurn !== "boolean")
  )
    invalid();
  return {
    enabled: value.enabled,
    consolidation: value.consolidation,
    autoSaveMemories: value.autoSaveMemories,
    learnEveryTurn: value.learnEveryTurn ?? false,
    agentsOff: list(value.agentsOff, LEARNING_AGENT_LIST_LIMIT, (entry) => text(entry, ID_LIMIT)),
  };
}

export function decodeLearningOverview(value: unknown): LearningOverview | null {
  if (value === null) return null;
  if (!isDynamicRecord(value)) invalid();
  return {
    settings: decodeLearningSettings(value.settings),
    pending: list(value.pending, LEARNING_LIST_LIMIT, decodeProposal),
    history: list(value.history, LEARNING_HISTORY_LIMIT, decodeRevision),
    instructionSplits: list(value.instructionSplits, LEARNING_INSTRUCTION_SPLIT_LIMIT, decodeInstructionSplit),
    regressions: list(value.regressions, LEARNING_REGRESSION_LIMIT, decodeRegression),
    pendingCount: count(value.pendingCount),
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

export function decodeLearningChange(value: unknown): LearningChange {
  if (!isDynamicRecord(value)) invalid();
  return { pendingCount: count(value.pendingCount) };
}
