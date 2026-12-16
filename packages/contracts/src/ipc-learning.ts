export const LEARNING_TARGETS = ["memory", "skill", "lesson"] as const;
export type LearningTarget = (typeof LEARNING_TARGETS)[number];

export const LEARNING_OPERATIONS = ["add", "update", "merge", "retire", "confirm", "promote"] as const;
export type LearningOperation = (typeof LEARNING_OPERATIONS)[number];

export const LEARNING_SIGNALS = [
  "explicit",
  "correction",
  "verified_outcome",
  "repeated_failure",
  "consolidation",
  "expiry",
] as const;
export type LearningSignal = (typeof LEARNING_SIGNALS)[number];

export const LEARNING_DURABILITIES = ["durable", "semi", "ephemeral"] as const;
export type LearningDurability = (typeof LEARNING_DURABILITIES)[number];

export const LEARNING_STATUSES = ["pending", "applied", "rejected", "rolled_back", "expired", "blocked"] as const;
export type LearningStatus = (typeof LEARNING_STATUSES)[number];

export const LEARNING_ENTITY_KINDS = ["agent-memory", "universal-memory", "skill"] as const;
export type LearningEntityKind = (typeof LEARNING_ENTITY_KINDS)[number];

export type LearningScope = "universal" | `agent:${string}`;

export const LEARNING_TEXT_LIMIT = 600;
export const LEARNING_REASON_LIMIT = 200;
export const LEARNING_EVIDENCE_LIMIT = 12;
export const LEARNING_LIST_LIMIT = 200;
export const LEARNING_HISTORY_LIMIT = 100;
export const LEARNING_AGENT_LIST_LIMIT = 500;

export interface LearningEvidence {
  agentId: string;
  threadId: string | null;
  messageId: string;
}

export interface LearningProposal {
  id: string;
  batchId: string;
  scope: LearningScope;
  target: LearningTarget;
  operation: LearningOperation;
  targetId: string | null;
  text: string;
  beforeText: string | null;
  reason: string;
  evidence: LearningEvidence[];
  relatedIds: string[];
  signal: LearningSignal;
  durability: LearningDurability;
  confidence: number;
  status: LearningStatus;
  createdAt: string;
  decidedAt: string | null;
}

export interface LearningRevision {
  id: string;
  proposalId: string;
  batchId: string;
  scope: LearningScope;
  target: LearningTarget;
  operation: LearningOperation;
  entityKind: LearningEntityKind;
  entityId: string;
  beforeText: string | null;
  afterText: string | null;
  appliedAt: string;
  rolledBackAt: string | null;
}

export interface LearningRegression {
  proposalId: string;
  scope: LearningScope;
  target: LearningTarget;
  operation: LearningOperation;
  beforeText: string | null;
  afterText: string | null;
  beforeTurns: number;
  beforeFailures: number;
  afterTurns: number;
  afterFailures: number;
  reverted: boolean;
  checkedAt: string;
}

export const LEARNING_REGRESSION_LIMIT = 50;

export interface LearningSettings {
  enabled: boolean;
  consolidation: boolean;
  autoSaveMemories: boolean;
  learnEveryTurn: boolean;
  agentsOff: string[];
}

export const LEARNING_LIVING_FILES = ["SOUL.md", "MEMORY.md", "USER.md"] as const;
export type LearningLivingFile = (typeof LEARNING_LIVING_FILES)[number];

export const LEARNING_INSTRUCTION_SPLIT_LIMIT = 500;

export interface LearningInstructionSplit {
  agentId: string;
  splitAt: string;
  files: LearningLivingFile[];
  restoredAt: string | null;
  keptEdited: LearningLivingFile[];
  editedCopy: string | null;
}

export interface LearningOverview {
  settings: LearningSettings;
  pending: LearningProposal[];
  history: LearningRevision[];
  instructionSplits: LearningInstructionSplit[];
  regressions: LearningRegression[];
  pendingCount: number;
}

export interface LearningChange {
  pendingCount: number;
}

type LearningDecision = "approve" | "reject";

export interface DecideLearningInput {
  proposalId: string;
  decision: LearningDecision;
  text?: string;
}

export type UndoLearningInput = { revisionId: string } | { batchId: string } | { instructionSplitAgentId: string };

export interface LearnFromChatInput {
  agentId: string;
}

export const LEARN_FROM_CHAT_RESULTS = ["started", "busy", "off", "limit", "nothing"] as const;
export type LearnFromChatResult = (typeof LEARN_FROM_CHAT_RESULTS)[number];

export type LearningResult = { ok: true } | { ok: false; reason: LearningRefusal };

export const LEARNING_REFUSALS = [
  "missing",
  "decided",
  "locked",
  "conflict",
  "failed",
  "empty",
  "full",
  "too-long",
] as const;
export type LearningRefusal = (typeof LEARNING_REFUSALS)[number];

export function learningAgentScope(agentId: string): LearningScope {
  return `agent:${agentId}`;
}

export function learningScopeAgentId(scope: LearningScope): string | null {
  return scope === "universal" ? null : scope.slice("agent:".length);
}

export function isLearningScope(value: unknown): value is LearningScope {
  return (
    typeof value === "string" &&
    (value === "universal" || (value.startsWith("agent:") && value.length > 6 && value.length <= 206))
  );
}
