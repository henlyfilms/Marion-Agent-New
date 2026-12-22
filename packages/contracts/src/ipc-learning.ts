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
export const LEARNING_HISTORY_LIMIT = 100;
export const LEARNING_AGENT_LIST_LIMIT = 500;

export interface LearningEvidence {
  agentId: string;
  threadId: string | null;
  messageId: string;
}

export const LEARNING_DROP_REASONS = [
  "locked_rule",
  "owner_item",
  "unknown_target",
  "empty",
  "regressed",
  "full",
  "too_long",
  "expired",
  "failed",
] as const;
export type LearningDropReason = (typeof LEARNING_DROP_REASONS)[number];

export interface LearningDroppedChange {
  proposalId: string;
  scope: LearningScope;
  target: LearningTarget;
  operation: LearningOperation;
  text: string;
  reason: LearningDropReason;
  droppedAt: string;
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
export const LEARNING_SKILL_PROPOSAL_LIMIT = 50;
export const LEARNING_SKILL_TEXT_LIMIT = 11 * 1024 * 1024;

export interface LearningSettings {
  enabled: boolean;
  consolidation: boolean;
  learnEveryTurn: boolean;
  agentsOff: string[];
  channelSearch: boolean;
  otherChatsSearch: boolean;
  skillProposals: boolean;
}

export const LEARNING_CONFLICT_KINDS = ["memory", "skill", "setting"] as const;
export type LearningConflictKind = (typeof LEARNING_CONFLICT_KINDS)[number];

export const LEARNING_CONFLICT_METHODS = ["rule", "meaning"] as const;
type LearningConflictMethod = (typeof LEARNING_CONFLICT_METHODS)[number];

export interface LearningConflict {
  id: string;
  scope: LearningScope;
  kind: LearningConflictKind;
  method: LearningConflictMethod;
  keptText: string;
  markedText: string;
  retired: boolean;
  revisionId: string | null;
  restoredAt: string | null;
  detectedAt: string;
}

export interface LearningSkillProposal {
  proposalId: string;
  agentId: string;
  skillId: string;
  skillName: string;
  universal: boolean;
  beforeText: string;
  afterText: string;
  createdAt: string;
}

export interface DecideSkillProposalInput {
  proposalId: string;
  accept: boolean;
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

export const LEARNING_UNSPLIT_REASONS = ["no-sections", "kept-existing", "read-only", "too-large"] as const;
export type LearningUnsplitReason = (typeof LEARNING_UNSPLIT_REASONS)[number];

export interface LearningUnsplitInstructions {
  agentId: string;
  reason: LearningUnsplitReason;
}

export interface LearningOverview {
  settings: LearningSettings;
  history: LearningRevision[];
  dropped: LearningDroppedChange[];
  instructionSplits: LearningInstructionSplit[];
  unsplitInstructions: LearningUnsplitInstructions[];
  regressions: LearningRegression[];
  conflicts: LearningConflict[];
  skillProposals: LearningSkillProposal[];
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
