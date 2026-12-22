import type { DatabaseSync } from "node:sqlite";
import {
  isLearningScope,
  LEARNING_DROP_REASONS,
  LEARNING_DURABILITIES,
  LEARNING_ENTITY_KINDS,
  LEARNING_OPERATIONS,
  LEARNING_SIGNALS,
  LEARNING_STATUSES,
  LEARNING_TARGETS,
  type LearningDropReason,
  type LearningDurability,
  type LearningEntityKind,
  type LearningEvidence,
  type LearningOperation,
  type LearningScope,
  type LearningSignal,
  type LearningStatus,
  type LearningTarget,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import {
  checkedColumn,
  databaseRow,
  databaseRows,
  optionalNumberColumn,
  optionalStringColumn,
  requiredNumberColumn,
  requiredStringColumn,
} from "../database/database-rows";
import { withTransaction } from "../database/sqlite-transaction";
import type { MemoryInclusion } from "./learning-rules";
import type { ChatScopeFilter } from "./learning-vector-store";

export interface StoredProposal {
  readonly id: string;
  readonly batchId: string;
  readonly scope: LearningScope;
  readonly target: LearningTarget;
  readonly operation: LearningOperation;
  readonly targetId: string | null;
  readonly text: string;
  readonly reason: string;
  readonly evidence: LearningEvidence[];
  readonly relatedIds: string[];
  readonly signal: LearningSignal;
  readonly durability: LearningDurability;
  readonly confidence: number;
  readonly fingerprint: string;
  readonly status: LearningStatus;
  readonly createdAt: string;
  readonly decidedAt: string | null;
  readonly inclusion?: MemoryInclusion | undefined;
  readonly site?: string | undefined;
  readonly appliedBy?: LearningAppliedBy | undefined;
}

type LearningAppliedBy = "auto" | "owner";

type EditCheckVerdict = "kept" | "reverted" | "unjudged" | "revert_failed";

export interface StoredEditCheck {
  readonly proposalId: string;
  readonly verdict: EditCheckVerdict;
  readonly beforeTurns: number;
  readonly beforeFailures: number;
  readonly afterTurns: number;
  readonly afterFailures: number;
  readonly checkedAt: string;
}

export interface StoredReviewState {
  readonly lastReviewAt: number | null;
  readonly lastFailureAt: number | null;
}

export interface IndexedChatMessage {
  readonly agentId: string;
  readonly threadId: string | null;
  readonly messageId: string;
  readonly author: string;
  readonly createdAt: string;
  readonly text: string;
}

export interface ChatSearchHit extends IndexedChatMessage {
  readonly snippet: string;
}

export interface ChatSearchScope {
  readonly agentId: string;
  readonly channelIds: readonly string[];
  readonly directAgentIds: readonly string[];
  readonly threadId?: string;
}

const CHANNEL_OWNER_PREFIX = "channel:";

export function channelIndexOwner(channelId: string): string {
  return `${CHANNEL_OWNER_PREFIX}${channelId}`;
}

export function indexedChannelId(ownerId: string): string | null {
  return ownerId.startsWith(CHANNEL_OWNER_PREFIX) ? ownerId.slice(CHANNEL_OWNER_PREFIX.length) : null;
}

export function chatScopeFilter(scope: ChatSearchScope): ChatScopeFilter {
  if (scope.threadId !== undefined)
    return { sql: "(m.agent_id = ? AND m.thread_id = ?)", params: [scope.agentId, scope.threadId] };
  const channels = scope.channelIds.map(channelIndexOwner);
  const others = scope.directAgentIds.filter(
    (agentId) => agentId !== scope.agentId && indexedChannelId(agentId) === null,
  );
  return {
    sql: `(m.agent_id = ? OR m.agent_id IN (SELECT value FROM json_each(?))
      OR (m.thread_id IS NULL AND m.agent_id IN (SELECT value FROM json_each(?))))`,
    params: [scope.agentId, JSON.stringify(channels), JSON.stringify(others)],
  };
}

type ConflictKind = "memory" | "skill" | "setting";
type ConflictMethod = "rule" | "meaning";

export interface StoredConflict {
  readonly id: string;
  readonly scope: LearningScope;
  readonly kind: ConflictKind;
  readonly method: ConflictMethod;
  readonly keptId: string;
  readonly keptText: string;
  readonly markedId: string;
  readonly markedText: string;
  readonly action: "retired" | "flagged";
  readonly proposalId: string | null;
  readonly detectedAt: string;
}

type RefinementDecision = "waiting" | "accepted" | "declined" | "stale";

export interface StoredSkillRefinement {
  readonly proposalId: string;
  readonly agentId: string;
  readonly skillId: string;
  readonly skillName: string;
  readonly universal: boolean;
  readonly baseRevision: number;
  readonly description: string;
  readonly beforeInstructions: string;
  readonly afterInstructions: string;
  readonly decision: RefinementDecision;
  readonly decidedAt: string | null;
  readonly createdAt: string;
}

const CONFLICT_KINDS = ["memory", "skill", "setting"] as const;
const CONFLICT_METHODS = ["rule", "meaning"] as const;
const CONFLICT_ACTIONS = ["retired", "flagged"] as const;
const REFINEMENT_DECISIONS = ["waiting", "accepted", "declined", "stale"] as const;
const STORED_TEXT_LIMIT = 600;

function conflictFromRow(row: DynamicRecord): StoredConflict {
  const scope = requiredStringColumn(row, "scope");
  if (!isLearningScope(scope)) throw new Error("Invalid SQLite column scope.");
  return {
    id: requiredStringColumn(row, "contradiction_id"),
    scope,
    kind: checkedColumn(row, "kind", CONFLICT_KINDS),
    method: checkedColumn(row, "method", CONFLICT_METHODS),
    keptId: requiredStringColumn(row, "kept_id"),
    keptText: requiredStringColumn(row, "kept_text"),
    markedId: requiredStringColumn(row, "marked_id"),
    markedText: requiredStringColumn(row, "marked_text"),
    action: checkedColumn(row, "action", CONFLICT_ACTIONS),
    proposalId: optionalStringColumn(row, "proposal_id"),
    detectedAt: requiredStringColumn(row, "detected_at"),
  };
}

function refinementFromRow(row: DynamicRecord): StoredSkillRefinement {
  return {
    proposalId: requiredStringColumn(row, "proposal_id"),
    agentId: requiredStringColumn(row, "agent_id"),
    skillId: requiredStringColumn(row, "skill_id"),
    skillName: requiredStringColumn(row, "skill_name"),
    universal: requiredNumberColumn(row, "universal") === 1,
    baseRevision: requiredNumberColumn(row, "base_revision"),
    description: requiredStringColumn(row, "description"),
    beforeInstructions: requiredStringColumn(row, "before_instructions"),
    afterInstructions: requiredStringColumn(row, "after_instructions"),
    decision: checkedColumn(row, "decision", REFINEMENT_DECISIONS),
    decidedAt: optionalStringColumn(row, "decided_at"),
    createdAt: requiredStringColumn(row, "created_at"),
  };
}

export interface StoredRevision {
  readonly id: string;
  readonly proposalId: string;
  readonly entityKind: LearningEntityKind;
  readonly entityId: string;
  readonly before: DynamicRecord | null;
  readonly after: DynamicRecord | null;
  readonly appliedAt: string;
  readonly rolledBackAt: string | null;
}

export interface StoredProvenance {
  readonly entityKind: LearningEntityKind;
  readonly entityId: string;
  readonly sourceProposalId: string | null;
  readonly durability: LearningDurability;
  readonly lastConfirmedAt: string;
  readonly sources: number;
  readonly expiresAt: string | null;
}

const EVIDENCE_LIMIT = 12;
const RELATED_LIMIT = 20;

function encodeEvidence(evidence: readonly LearningEvidence[], relatedIds: readonly string[]): string {
  return JSON.stringify({ refs: evidence.slice(0, EVIDENCE_LIMIT), items: relatedIds.slice(0, RELATED_LIMIT) });
}

function isEvidence(value: unknown): value is LearningEvidence {
  return (
    isDynamicRecord(value) &&
    isString(value.agentId) &&
    isString(value.messageId) &&
    (value.threadId === null || isString(value.threadId))
  );
}

function decodeEvidence(json: string): { evidence: LearningEvidence[]; relatedIds: string[] } {
  const parsed = JSON.parse(json);
  if (!isDynamicRecord(parsed)) return { evidence: [], relatedIds: [] };
  const refs = Array.isArray(parsed.refs) ? parsed.refs.filter(isEvidence).slice(0, EVIDENCE_LIMIT) : [];
  const items = Array.isArray(parsed.items) ? parsed.items.filter(isString).slice(0, RELATED_LIMIT) : [];
  return {
    evidence: refs.map((ref) => ({ agentId: ref.agentId, threadId: ref.threadId, messageId: ref.messageId })),
    relatedIds: items,
  };
}

function decodeJsonRecord(value: string | null): DynamicRecord | null {
  if (value === null) return null;
  const parsed = JSON.parse(value);
  return isDynamicRecord(parsed) ? parsed : null;
}

function proposalFromRow(row: DynamicRecord): StoredProposal {
  const scope = requiredStringColumn(row, "scope");
  if (!isLearningScope(scope)) throw new Error("Invalid SQLite column scope.");
  const { evidence, relatedIds } = decodeEvidence(requiredStringColumn(row, "evidence_json"));
  return {
    id: requiredStringColumn(row, "proposal_id"),
    batchId: requiredStringColumn(row, "batch_id"),
    scope,
    target: checkedColumn(row, "target", LEARNING_TARGETS),
    operation: checkedColumn(row, "operation", LEARNING_OPERATIONS),
    targetId: optionalStringColumn(row, "target_id"),
    text: requiredStringColumn(row, "text"),
    reason: requiredStringColumn(row, "reason"),
    evidence,
    relatedIds,
    signal: checkedColumn(row, "signal", LEARNING_SIGNALS),
    durability: checkedColumn(row, "durability", LEARNING_DURABILITIES),
    confidence: requiredNumberColumn(row, "confidence"),
    fingerprint: requiredStringColumn(row, "fingerprint"),
    status: checkedColumn(row, "status", LEARNING_STATUSES),
    createdAt: requiredStringColumn(row, "created_at"),
    decidedAt: optionalStringColumn(row, "decided_at"),
    ...optionalPlacement(row),
  };
}

const INCLUSIONS = ["essential", "searchable"] as const;
const APPLIED_BY = ["auto", "owner"] as const;
const EDIT_CHECK_VERDICTS = ["kept", "reverted", "unjudged", "revert_failed"] as const;

function optionalPlacement(row: DynamicRecord): Pick<StoredProposal, "inclusion" | "site" | "appliedBy"> {
  const inclusion =
    row.inclusion === null || row.inclusion === undefined ? null : checkedColumn(row, "inclusion", INCLUSIONS);
  const site = optionalStringColumn(row, "site");
  const appliedBy =
    row.applied_by === null || row.applied_by === undefined ? null : checkedColumn(row, "applied_by", APPLIED_BY);
  return {
    ...(inclusion === null ? {} : { inclusion }),
    ...(site === null ? {} : { site }),
    ...(appliedBy === null ? {} : { appliedBy }),
  };
}

function editCheckFromRow(row: DynamicRecord): StoredEditCheck {
  return {
    proposalId: requiredStringColumn(row, "proposal_id"),
    verdict: checkedColumn(row, "verdict", EDIT_CHECK_VERDICTS),
    beforeTurns: requiredNumberColumn(row, "before_turns"),
    beforeFailures: requiredNumberColumn(row, "before_failures"),
    afterTurns: requiredNumberColumn(row, "after_turns"),
    afterFailures: requiredNumberColumn(row, "after_failures"),
    checkedAt: requiredStringColumn(row, "checked_at"),
  };
}

function chatMessageFromRow(row: DynamicRecord): IndexedChatMessage {
  return {
    agentId: requiredStringColumn(row, "agent_id"),
    threadId: optionalStringColumn(row, "thread_id"),
    messageId: requiredStringColumn(row, "message_id"),
    author: requiredStringColumn(row, "author"),
    createdAt: requiredStringColumn(row, "created_at"),
    text: requiredStringColumn(row, "text"),
  };
}

function ftsQuery(query: string): string | null {
  const terms = query
    .normalize("NFKC")
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((term) => term.length > 0)
    .slice(0, 12);
  if (terms.length === 0) return null;
  return terms.map((term) => `"${term}"*`).join(" ");
}

function chatMessageKey(agentId: string, threadId: string | null, messageId: string): string {
  return `${agentId}\u0000${threadId ?? ""}\u0000${messageId}`;
}

function revisionFromRow(row: DynamicRecord): StoredRevision {
  return {
    id: requiredStringColumn(row, "revision_id"),
    proposalId: requiredStringColumn(row, "proposal_id"),
    entityKind: checkedColumn(row, "entity_kind", LEARNING_ENTITY_KINDS),
    entityId: requiredStringColumn(row, "entity_id"),
    before: decodeJsonRecord(optionalStringColumn(row, "before_json")),
    after: decodeJsonRecord(optionalStringColumn(row, "after_json")),
    appliedAt: requiredStringColumn(row, "applied_at"),
    rolledBackAt: optionalStringColumn(row, "rolled_back_at"),
  };
}

function provenanceFromRow(row: DynamicRecord): StoredProvenance {
  return {
    entityKind: checkedColumn(row, "entity_kind", LEARNING_ENTITY_KINDS),
    entityId: requiredStringColumn(row, "entity_id"),
    sourceProposalId: optionalStringColumn(row, "source_proposal_id"),
    durability: checkedColumn(row, "durability", LEARNING_DURABILITIES),
    lastConfirmedAt: requiredStringColumn(row, "last_confirmed_at"),
    sources: requiredNumberColumn(row, "sources"),
    expiresAt: optionalStringColumn(row, "expires_at"),
  };
}

const FULL_INDEX_CURSOR_PREFIX = "full:";

function fullIndexCursorKey(channelId: string): string {
  return `${FULL_INDEX_CURSOR_PREFIX}${channelId}`;
}

function cursorChannelId(key: string): string {
  return key.startsWith(FULL_INDEX_CURSOR_PREFIX) ? key.slice(FULL_INDEX_CURSOR_PREFIX.length) : key;
}

export class LearningStore {
  readonly #connection: () => DatabaseSync;

  constructor(connection: () => DatabaseSync) {
    this.#connection = connection;
  }

  insertProposal(proposal: StoredProposal): void {
    this.#connection()
      .prepare(
        `INSERT INTO learning_proposals
          (proposal_id, batch_id, scope, target, operation, target_id, text, reason, evidence_json, signal,
           durability, confidence, fingerprint, status, created_at, decided_at, inclusion, site, applied_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        proposal.id,
        proposal.batchId,
        proposal.scope,
        proposal.target,
        proposal.operation,
        proposal.targetId,
        proposal.text,
        proposal.reason,
        encodeEvidence(proposal.evidence, proposal.relatedIds),
        proposal.signal,
        proposal.durability,
        Math.round(Math.min(100, Math.max(0, proposal.confidence))),
        proposal.fingerprint,
        proposal.status,
        proposal.createdAt,
        proposal.decidedAt,
        proposal.inclusion ?? null,
        proposal.site ?? null,
        proposal.status === "applied" ? (proposal.appliedBy ?? null) : null,
      );
  }

  proposal(id: string): StoredProposal | null {
    const row = databaseRow(
      this.#connection().prepare("SELECT * FROM learning_proposals WHERE proposal_id = ?").get(id),
    );
    return row ? proposalFromRow(row) : null;
  }

  pending(): StoredProposal[] {
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT * FROM learning_proposals WHERE status = 'pending'
             AND proposal_id NOT IN (SELECT proposal_id FROM learning_skill_refinements)
           ORDER BY created_at, rowid`,
        )
        .all(),
    ).map(proposalFromRow);
  }

  saveConflict(conflict: StoredConflict): void {
    this.#connection()
      .prepare(
        `INSERT OR IGNORE INTO learning_contradictions
          (contradiction_id, scope, kind, method, kept_id, kept_text, marked_id, marked_text, action, proposal_id,
           detected_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        conflict.id,
        conflict.scope,
        conflict.kind,
        conflict.method,
        conflict.keptId,
        conflict.keptText.slice(0, STORED_TEXT_LIMIT),
        conflict.markedId,
        conflict.markedText.slice(0, STORED_TEXT_LIMIT),
        conflict.action,
        conflict.proposalId,
        conflict.detectedAt,
      );
  }

  knowsConflict(leftId: string, rightId: string): boolean {
    return (
      databaseRow(
        this.#connection()
          .prepare(
            `SELECT 1 AS known FROM learning_contradictions
             WHERE (kept_id = ? AND marked_id = ?) OR (kept_id = ? AND marked_id = ?) LIMIT 1`,
          )
          .get(leftId, rightId, rightId, leftId),
      ) !== null
    );
  }

  conflicts(limit: number): StoredConflict[] {
    return databaseRows(
      this.#connection()
        .prepare("SELECT * FROM learning_contradictions ORDER BY detected_at DESC, rowid DESC LIMIT ?")
        .all(limit),
    ).map(conflictFromRow);
  }

  saveSkillRefinement(refinement: StoredSkillRefinement): void {
    const connection = this.#connection();
    withTransaction(connection, () => {
      connection
        .prepare(
          `INSERT INTO learning_skill_refinements
            (proposal_id, agent_id, skill_id, skill_name, universal, base_revision, description, before_instructions,
             after_instructions, decision, decided_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          refinement.proposalId,
          refinement.agentId,
          refinement.skillId,
          refinement.skillName,
          refinement.universal ? 1 : 0,
          refinement.baseRevision,
          refinement.description,
          refinement.beforeInstructions,
          refinement.afterInstructions,
          refinement.decision,
          refinement.decidedAt,
        );
    });
  }

  skillRefinement(proposalId: string): StoredSkillRefinement | null {
    const row = databaseRow(
      this.#connection()
        .prepare(
          `SELECT r.*, p.created_at FROM learning_skill_refinements r
           JOIN learning_proposals p ON p.proposal_id = r.proposal_id WHERE r.proposal_id = ?`,
        )
        .get(proposalId),
    );
    return row ? refinementFromRow(row) : null;
  }

  oldestWaitingSkillRefinements(limit: number): StoredSkillRefinement[] {
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT r.*, p.created_at FROM learning_skill_refinements r
           JOIN learning_proposals p ON p.proposal_id = r.proposal_id
           WHERE r.decision = 'waiting' ORDER BY p.created_at, p.rowid LIMIT ?`,
        )
        .all(limit),
    )
      .map(refinementFromRow)
      .reverse();
  }

  decideSkillRefinement(
    proposalId: string,
    decision: Exclude<RefinementDecision, "waiting">,
    status: "applied" | "rejected" | "expired" | "blocked",
    at: string,
  ): void {
    const connection = this.#connection();
    withTransaction(connection, () => {
      connection
        .prepare("UPDATE learning_skill_refinements SET decision = ?, decided_at = ? WHERE proposal_id = ?")
        .run(decision, at, proposalId);
      connection
        .prepare(
          `UPDATE learning_proposals SET status = ?, decided_at = ?,
             applied_by = CASE WHEN ? = 'applied' THEN 'owner' ELSE applied_by END,
             refusal = CASE WHEN ? = 'blocked' THEN 'locked_rule' ELSE refusal END
           WHERE proposal_id = ?`,
        )
        .run(status, at, status, status, proposalId);
    });
  }

  reviseProposal(proposal: StoredProposal): void {
    this.#connection()
      .prepare(
        "UPDATE learning_proposals SET operation = ?, target_id = ?, text = ?, fingerprint = ? WHERE proposal_id = ?",
      )
      .run(proposal.operation, proposal.targetId, proposal.text, proposal.fingerprint, proposal.id);
  }

  forgetProposal(id: string): void {
    this.#connection().prepare("DELETE FROM learning_proposals WHERE proposal_id = ?").run(id);
  }

  markApplied(id: string, decidedAt: string): void {
    this.#connection()
      .prepare(
        "UPDATE learning_proposals SET status = 'applied', applied_by = 'auto', decided_at = ? WHERE proposal_id = ?",
      )
      .run(decidedAt, id);
  }

  markRolledBackProposal(id: string, decidedAt: string): void {
    this.#connection()
      .prepare("UPDATE learning_proposals SET status = 'rolled_back', decided_at = ? WHERE proposal_id = ?")
      .run(decidedAt, id);
  }

  drop(id: string, reason: LearningDropReason, decidedAt: string): void {
    this.#connection()
      .prepare("UPDATE learning_proposals SET status = 'blocked', refusal = ?, decided_at = ? WHERE proposal_id = ?")
      .run(reason, decidedAt, id);
  }

  dropped(limit: number): { proposal: StoredProposal; reason: LearningDropReason; at: string }[] {
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT * FROM learning_proposals WHERE refusal IS NOT NULL AND decided_at IS NOT NULL
           ORDER BY decided_at DESC, rowid DESC LIMIT ?`,
        )
        .all(limit),
    ).map((row) => ({
      proposal: proposalFromRow(row),
      reason: checkedColumn(row, "refusal", LEARNING_DROP_REASONS),
      at: requiredStringColumn(row, "decided_at"),
    }));
  }

  insertRevisions(revisions: readonly StoredRevision[]): void {
    const connection = this.#connection();
    withTransaction(connection, () => {
      const insert = connection.prepare(
        `INSERT INTO learning_revisions
          (revision_id, proposal_id, entity_kind, entity_id, before_json, after_json, applied_at, rolled_back_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const revision of revisions)
        insert.run(
          revision.id,
          revision.proposalId,
          revision.entityKind,
          revision.entityId,
          revision.before === null ? null : JSON.stringify(revision.before),
          revision.after === null ? null : JSON.stringify(revision.after),
          revision.appliedAt,
          revision.rolledBackAt,
        );
    });
  }

  revision(id: string): StoredRevision | null {
    const row = databaseRow(
      this.#connection().prepare("SELECT * FROM learning_revisions WHERE revision_id = ?").get(id),
    );
    return row ? revisionFromRow(row) : null;
  }

  revisionsOfProposal(proposalId: string): StoredRevision[] {
    return databaseRows(
      this.#connection()
        .prepare("SELECT * FROM learning_revisions WHERE proposal_id = ? ORDER BY applied_at, rowid")
        .all(proposalId),
    ).map(revisionFromRow);
  }

  revisionsOfEntity(entityKind: LearningEntityKind, entityId: string): StoredRevision[] {
    return databaseRows(
      this.#connection()
        .prepare("SELECT * FROM learning_revisions WHERE entity_kind = ? AND entity_id = ? ORDER BY applied_at, rowid")
        .all(entityKind, entityId),
    ).map(revisionFromRow);
  }

  revisionsOfBatch(batchId: string): StoredRevision[] {
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT r.* FROM learning_revisions r JOIN learning_proposals p ON p.proposal_id = r.proposal_id
           WHERE p.batch_id = ? ORDER BY r.applied_at, r.rowid`,
        )
        .all(batchId),
    ).map(revisionFromRow);
  }

  history(limit: number): { revision: StoredRevision; proposal: StoredProposal }[] {
    const rows = databaseRows(
      this.#connection()
        .prepare("SELECT * FROM learning_revisions ORDER BY applied_at DESC, rowid DESC LIMIT ?")
        .all(limit),
    ).map(revisionFromRow);
    return rows.flatMap((revision) => {
      const proposal = this.proposal(revision.proposalId);
      return proposal ? [{ revision, proposal }] : [];
    });
  }

  markRolledBack(revisionId: string, at: string): void {
    this.#connection()
      .prepare("UPDATE learning_revisions SET rolled_back_at = ? WHERE revision_id = ? AND rolled_back_at IS NULL")
      .run(at, revisionId);
  }

  provenance(entityKind: LearningEntityKind, entityId: string): StoredProvenance | null {
    const row = databaseRow(
      this.#connection()
        .prepare("SELECT * FROM learning_provenance WHERE entity_kind = ? AND entity_id = ?")
        .get(entityKind, entityId),
    );
    return row ? provenanceFromRow(row) : null;
  }

  saveProvenance(provenance: StoredProvenance): void {
    this.#connection()
      .prepare(
        `INSERT INTO learning_provenance
          (entity_kind, entity_id, source_proposal_id, durability, last_confirmed_at, sources, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(entity_kind, entity_id) DO UPDATE SET
           source_proposal_id = excluded.source_proposal_id, durability = excluded.durability,
           last_confirmed_at = excluded.last_confirmed_at, sources = excluded.sources, expires_at = excluded.expires_at`,
      )
      .run(
        provenance.entityKind,
        provenance.entityId,
        provenance.sourceProposalId,
        provenance.durability,
        provenance.lastConfirmedAt,
        Math.max(1, provenance.sources),
        provenance.expiresAt,
      );
  }

  forgetProvenance(entityKind: LearningEntityKind, entityId: string): void {
    this.#connection()
      .prepare("DELETE FROM learning_provenance WHERE entity_kind = ? AND entity_id = ?")
      .run(entityKind, entityId);
  }

  expiredProvenance(now: string): StoredProvenance[] {
    return databaseRows(
      this.#connection()
        .prepare("SELECT * FROM learning_provenance WHERE expires_at IS NOT NULL AND expires_at <= ?")
        .all(now),
    ).map(provenanceFromRow);
  }

  reviewState(agentId: string): StoredReviewState {
    const row = databaseRow(
      this.#connection().prepare("SELECT * FROM learning_review_state WHERE agent_id = ?").get(agentId),
    );
    return row
      ? {
          lastReviewAt: optionalNumberColumn(row, "last_review_at"),
          lastFailureAt: optionalNumberColumn(row, "last_failure_at"),
        }
      : { lastReviewAt: null, lastFailureAt: null };
  }

  reviewsOn(day: string): number {
    const row = databaseRow(
      this.#connection().prepare("SELECT reviews FROM learning_review_days WHERE day = ?").get(day),
    );
    return row ? requiredNumberColumn(row, "reviews") : 0;
  }

  markReviewStarted(agentId: string, at: number, day: string): void {
    const connection = this.#connection();
    withTransaction(connection, () => {
      connection.prepare("DELETE FROM learning_review_days WHERE day <> ?").run(day);
      connection
        .prepare(
          `INSERT INTO learning_review_days (day, reviews) VALUES (?, 1)
           ON CONFLICT(day) DO UPDATE SET reviews = reviews + 1`,
        )
        .run(day);
      connection
        .prepare(
          `INSERT INTO learning_review_state (agent_id, last_review_at) VALUES (?, ?)
           ON CONFLICT(agent_id) DO UPDATE SET last_review_at = excluded.last_review_at`,
        )
        .run(agentId, at);
    });
  }

  markReviewFailed(agentId: string, at: number): void {
    this.#connection()
      .prepare(
        `INSERT INTO learning_review_state (agent_id, last_failure_at) VALUES (?, ?)
         ON CONFLICT(agent_id) DO UPDATE SET last_failure_at = excluded.last_failure_at`,
      )
      .run(agentId, at);
  }

  recordFailure(agentId: string, print: string, at: number, since: number, keep: number): number[] {
    const connection = this.#connection();
    return withTransaction(connection, () => {
      connection
        .prepare("DELETE FROM learning_failures WHERE agent_id = ? AND fingerprint = ? AND at < ?")
        .run(agentId, print, since);
      connection
        .prepare("INSERT INTO learning_failures (agent_id, fingerprint, at) VALUES (?, ?, ?)")
        .run(agentId, print, at);
      const times = databaseRows(
        connection
          .prepare(
            "SELECT at FROM learning_failures WHERE agent_id = ? AND fingerprint = ? ORDER BY at DESC, rowid DESC",
          )
          .all(agentId, print),
      ).map((row) => requiredNumberColumn(row, "at"));
      if (times.length > keep)
        connection
          .prepare(
            `DELETE FROM learning_failures WHERE rowid IN (
               SELECT rowid FROM learning_failures WHERE agent_id = ? AND fingerprint = ?
               ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?)`,
          )
          .run(agentId, print, keep);
      return times.slice(0, keep).reverse();
    });
  }

  recordTurnOutcome(agentId: string, at: number, failed: boolean): void {
    this.#connection()
      .prepare("INSERT INTO learning_turn_outcomes (agent_id, at, failed) VALUES (?, ?, ?)")
      .run(agentId, at, failed ? 1 : 0);
  }

  outcomesBefore(agentId: string | null, before: number, since: number, limit: number): boolean[] {
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT failed FROM learning_turn_outcomes WHERE agent_id = COALESCE(?, agent_id) AND at <= ? AND at >= ?
           ORDER BY at DESC, rowid DESC LIMIT ?`,
        )
        .all(agentId, before, since, limit),
    )
      .map((row) => requiredNumberColumn(row, "failed") === 1)
      .reverse();
  }

  outcomesAfter(agentId: string | null, after: number, limit: number): boolean[] {
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT failed FROM learning_turn_outcomes WHERE agent_id = COALESCE(?, agent_id) AND at > ?
           ORDER BY at, rowid LIMIT ?`,
        )
        .all(agentId, after, limit),
    ).map((row) => requiredNumberColumn(row, "failed") === 1);
  }

  pruneTurnOutcomes(before: number): void {
    this.#connection().prepare("DELETE FROM learning_turn_outcomes WHERE at < ?").run(before);
  }

  uncheckedAutoEdits(scope: string): StoredProposal[] {
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT p.* FROM learning_proposals p
           LEFT JOIN learning_edit_checks c ON c.proposal_id = p.proposal_id
           WHERE c.proposal_id IS NULL AND p.scope = ? AND p.status = 'applied'
             AND (p.applied_by = 'auto' OR p.proposal_id IN (
               SELECT proposal_id FROM learning_skill_refinements WHERE decision = 'accepted'))
             AND p.operation <> 'confirm' AND p.signal <> 'explicit'
           ORDER BY p.decided_at, p.rowid`,
        )
        .all(scope),
    ).map(proposalFromRow);
  }

  saveEditCheck(check: StoredEditCheck): void {
    this.#connection()
      .prepare(
        `INSERT INTO learning_edit_checks
          (proposal_id, verdict, before_turns, before_failures, after_turns, after_failures, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(proposal_id) DO UPDATE SET verdict = excluded.verdict, before_turns = excluded.before_turns,
           before_failures = excluded.before_failures, after_turns = excluded.after_turns,
           after_failures = excluded.after_failures, checked_at = excluded.checked_at`,
      )
      .run(
        check.proposalId,
        check.verdict,
        check.beforeTurns,
        check.beforeFailures,
        check.afterTurns,
        check.afterFailures,
        check.checkedAt,
      );
  }

  editCheck(proposalId: string): StoredEditCheck | null {
    const row = databaseRow(
      this.#connection().prepare("SELECT * FROM learning_edit_checks WHERE proposal_id = ?").get(proposalId),
    );
    return row ? editCheckFromRow(row) : null;
  }

  regressedFingerprints(): Set<string> {
    return new Set(
      databaseRows(
        this.#connection()
          .prepare(
            `SELECT p.fingerprint FROM learning_edit_checks c JOIN learning_proposals p ON p.proposal_id = c.proposal_id
             WHERE c.verdict IN ('reverted', 'revert_failed')`,
          )
          .all(),
      ).map((row) => requiredStringColumn(row, "fingerprint")),
    );
  }

  regressions(limit: number): { check: StoredEditCheck; proposal: StoredProposal }[] {
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT c.* FROM learning_edit_checks c
           WHERE c.verdict IN ('reverted', 'revert_failed') ORDER BY c.checked_at DESC LIMIT ?`,
        )
        .all(limit),
    ).flatMap((row) => {
      const check = editCheckFromRow(row);
      const proposal = this.proposal(check.proposalId);
      return proposal ? [{ check, proposal }] : [];
    });
  }

  indexChatMessages(messages: readonly IndexedChatMessage[]): number {
    if (messages.length === 0) return 0;
    const connection = this.#connection();
    return withTransaction(connection, () => {
      const upsert = connection.prepare(
        `INSERT INTO learning_chat_messages (message_key, agent_id, thread_id, message_id, author, created_at, text)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(message_key) DO UPDATE SET text = excluded.text, author = excluded.author
         WHERE learning_chat_messages.text <> excluded.text OR learning_chat_messages.author <> excluded.author`,
      );
      const forgetVector = connection.prepare(
        "DELETE FROM learning_vectors WHERE entity_kind = 'chat' AND entity_id = ?",
      );
      let changed = 0;
      for (const message of messages) {
        const key = chatMessageKey(message.agentId, message.threadId, message.messageId);
        const result = upsert.run(
          key,
          message.agentId,
          message.threadId,
          message.messageId,
          message.author,
          message.createdAt,
          message.text,
        );
        if (Number(result.changes) > 0) forgetVector.run(key);
        changed += Number(result.changes);
      }
      return changed;
    });
  }

  searchChat(scope: ChatSearchScope | string, query: string, limit: number): (ChatSearchHit & { key: string })[] {
    const match = ftsQuery(query);
    if (match === null) return [];
    const filter = chatScopeFilter(
      typeof scope === "string" ? { agentId: scope, channelIds: [], directAgentIds: [] } : scope,
    );
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT m.*, snippet(learning_chat_search, 0, '[', ']', ' … ', 24) AS hit
           FROM learning_chat_search JOIN learning_chat_messages m ON m.rowid = learning_chat_search.rowid
           WHERE learning_chat_search MATCH ? AND ${filter.sql}
           ORDER BY bm25(learning_chat_search), m.created_at DESC LIMIT ?`,
        )
        .all(match, ...filter.params, limit),
    ).map((row) => ({
      ...chatMessageFromRow(row),
      key: requiredStringColumn(row, "message_key"),
      snippet: requiredStringColumn(row, "hit"),
    }));
  }

  chatMessages(scope: ChatSearchScope, keys: readonly string[]): Map<string, IndexedChatMessage> {
    if (keys.length === 0) return new Map();
    const filter = chatScopeFilter(scope);
    return new Map(
      databaseRows(
        this.#connection()
          .prepare(
            `SELECT m.* FROM learning_chat_messages m
             WHERE m.message_key IN (SELECT value FROM json_each(?)) AND ${filter.sql}`,
          )
          .all(JSON.stringify(keys), ...filter.params),
      ).map((row) => [requiredStringColumn(row, "message_key"), chatMessageFromRow(row)]),
    );
  }

  channelCursor(channelId: string): number {
    const row = databaseRow(
      this.#connection()
        .prepare("SELECT through_sequence FROM learning_channel_cursors WHERE channel_id = ?")
        .get(fullIndexCursorKey(channelId)),
    );
    return row ? requiredNumberColumn(row, "through_sequence") : 0;
  }

  indexChannelMessages(channelId: string, messages: readonly IndexedChatMessage[], throughSequence: number): number {
    const connection = this.#connection();
    return withTransaction(connection, () => {
      const changed = this.indexChatMessages(messages);
      connection
        .prepare(
          `INSERT INTO learning_channel_cursors (channel_id, through_sequence) VALUES (?, ?)
           ON CONFLICT(channel_id) DO UPDATE SET through_sequence = MAX(through_sequence, excluded.through_sequence)`,
        )
        .run(fullIndexCursorKey(channelId), Math.max(0, Math.floor(throughSequence)));
      connection.prepare("DELETE FROM learning_channel_cursors WHERE channel_id = ?").run(channelId);
      return changed;
    });
  }

  forgetChatMessage(key: string): void {
    const connection = this.#connection();
    withTransaction(connection, () => {
      connection.prepare("DELETE FROM learning_chat_messages WHERE message_key = ?").run(key);
      connection.prepare("DELETE FROM learning_vectors WHERE entity_kind = 'chat' AND entity_id = ?").run(key);
    });
  }

  forgetChannel(channelId: string): void {
    const connection = this.#connection();
    const owner = channelIndexOwner(channelId);
    withTransaction(connection, () => {
      connection.prepare("DELETE FROM learning_chat_messages WHERE agent_id = ?").run(owner);
      connection.prepare("DELETE FROM learning_vectors WHERE owner_id = ?").run(owner);
      connection
        .prepare("DELETE FROM learning_channel_cursors WHERE channel_id IN (?, ?)")
        .run(channelId, fullIndexCursorKey(channelId));
    });
  }

  indexedChannels(): string[] {
    const keys = databaseRows(
      this.#connection().prepare("SELECT channel_id FROM learning_channel_cursors ORDER BY channel_id").all(),
    ).map((row) => requiredStringColumn(row, "channel_id"));
    return [...new Set(keys.map(cursorChannelId))];
  }

  forgetAgent(agentId: string): void {
    const connection = this.#connection();
    withTransaction(connection, () => {
      connection.prepare("DELETE FROM learning_review_state WHERE agent_id = ?").run(agentId);
      connection.prepare("DELETE FROM learning_failures WHERE agent_id = ?").run(agentId);
      connection.prepare("DELETE FROM learning_turn_outcomes WHERE agent_id = ?").run(agentId);
      connection.prepare("DELETE FROM learning_chat_messages WHERE agent_id = ?").run(agentId);
      connection.prepare("DELETE FROM learning_vectors WHERE owner_id = ?").run(agentId);
    });
  }
}
