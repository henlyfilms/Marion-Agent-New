import type { DatabaseSync } from "node:sqlite";
import {
  isLearningScope,
  LEARNING_DURABILITIES,
  LEARNING_ENTITY_KINDS,
  LEARNING_OPERATIONS,
  LEARNING_SIGNALS,
  LEARNING_STATUSES,
  LEARNING_TARGETS,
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

export type LearningAppliedBy = "auto" | "owner";

export type EditCheckVerdict = "kept" | "reverted" | "unjudged" | "revert_failed";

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

  pending(limit: number): StoredProposal[] {
    return databaseRows(
      this.#connection()
        .prepare("SELECT * FROM learning_proposals WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?")
        .all(limit),
    ).map(proposalFromRow);
  }

  pendingCount(agentId?: string): number {
    const row = databaseRow(
      agentId === undefined
        ? this.#connection().prepare("SELECT COUNT(*) AS n FROM learning_proposals WHERE status = 'pending'").get()
        : this.#connection()
            .prepare("SELECT COUNT(*) AS n FROM learning_proposals WHERE status = 'pending' AND scope = ?")
            .get(`agent:${agentId}`),
    );
    return row ? requiredNumberColumn(row, "n") : 0;
  }

  pendingFingerprints(): Set<string> {
    return new Set(
      databaseRows(
        this.#connection().prepare("SELECT fingerprint FROM learning_proposals WHERE status = 'pending'").all(),
      ).map((row) => requiredStringColumn(row, "fingerprint")),
    );
  }

  pendingOlderThan(createdBefore: string): StoredProposal[] {
    return databaseRows(
      this.#connection()
        .prepare("SELECT * FROM learning_proposals WHERE status = 'pending' AND created_at < ?")
        .all(createdBefore),
    ).map(proposalFromRow);
  }

  decide(id: string, status: LearningStatus, decidedAt: string, text?: string): boolean {
    const result =
      text === undefined
        ? this.#connection()
            .prepare("UPDATE learning_proposals SET status = ?, decided_at = ? WHERE proposal_id = ?")
            .run(status, decidedAt, id)
        : this.#connection()
            .prepare("UPDATE learning_proposals SET status = ?, decided_at = ?, text = ? WHERE proposal_id = ?")
            .run(status, decidedAt, text, id);
    return Number(result.changes) > 0;
  }

  markAppliedBy(id: string, appliedBy: LearningAppliedBy): void {
    this.#connection().prepare("UPDATE learning_proposals SET applied_by = ? WHERE proposal_id = ?").run(appliedBy, id);
  }

  claimPending(id: string, decidedAt: string): boolean {
    const result = this.#connection()
      .prepare(
        "UPDATE learning_proposals SET status = 'applied', decided_at = ? WHERE proposal_id = ? AND status = 'pending'",
      )
      .run(decidedAt, id);
    return Number(result.changes) > 0;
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

  outcomesBefore(agentId: string, before: number, since: number, limit: number): boolean[] {
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT failed FROM learning_turn_outcomes WHERE agent_id = ? AND at <= ? AND at >= ?
           ORDER BY at DESC, rowid DESC LIMIT ?`,
        )
        .all(agentId, before, since, limit),
    )
      .map((row) => requiredNumberColumn(row, "failed") === 1)
      .reverse();
  }

  outcomesAfter(agentId: string, after: number, limit: number): boolean[] {
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT failed FROM learning_turn_outcomes WHERE agent_id = ? AND at > ?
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
           WHERE c.proposal_id IS NULL AND p.scope = ? AND p.status = 'applied' AND p.applied_by = 'auto'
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

  regressions(limit: number): { check: StoredEditCheck; proposal: StoredProposal; seen: boolean }[] {
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT c.*, c.seen AS check_seen FROM learning_edit_checks c
           WHERE c.verdict IN ('reverted', 'revert_failed') ORDER BY c.checked_at DESC LIMIT ?`,
        )
        .all(limit),
    ).flatMap((row) => {
      const check = editCheckFromRow(row);
      const proposal = this.proposal(check.proposalId);
      return proposal ? [{ check, proposal, seen: requiredNumberColumn(row, "check_seen") === 1 }] : [];
    });
  }

  unseenRegressions(): number {
    const row = databaseRow(
      this.#connection()
        .prepare(
          "SELECT COUNT(*) AS n FROM learning_edit_checks WHERE verdict IN ('reverted', 'revert_failed') AND seen = 0",
        )
        .get(),
    );
    return row ? requiredNumberColumn(row, "n") : 0;
  }

  markRegressionsSeen(): void {
    this.#connection().prepare("UPDATE learning_edit_checks SET seen = 1 WHERE seen = 0").run();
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
      let changed = 0;
      for (const message of messages) {
        const result = upsert.run(
          chatMessageKey(message.agentId, message.threadId, message.messageId),
          message.agentId,
          message.threadId,
          message.messageId,
          message.author,
          message.createdAt,
          message.text,
        );
        changed += Number(result.changes);
      }
      return changed;
    });
  }

  searchChat(agentId: string, query: string, limit: number): ChatSearchHit[] {
    const match = ftsQuery(query);
    if (match === null) return [];
    return databaseRows(
      this.#connection()
        .prepare(
          `SELECT m.*, snippet(learning_chat_search, 0, '[', ']', ' … ', 24) AS hit
           FROM learning_chat_search JOIN learning_chat_messages m ON m.rowid = learning_chat_search.rowid
           WHERE learning_chat_search MATCH ? AND m.agent_id = ?
           ORDER BY bm25(learning_chat_search), m.created_at DESC LIMIT ?`,
        )
        .all(match, agentId, limit),
    ).map((row) => ({ ...chatMessageFromRow(row), snippet: requiredStringColumn(row, "hit") }));
  }

  forgetAgent(agentId: string): void {
    const connection = this.#connection();
    withTransaction(connection, () => {
      connection.prepare("DELETE FROM learning_review_state WHERE agent_id = ?").run(agentId);
      connection.prepare("DELETE FROM learning_failures WHERE agent_id = ?").run(agentId);
      connection.prepare("DELETE FROM learning_turn_outcomes WHERE agent_id = ?").run(agentId);
      connection.prepare("DELETE FROM learning_chat_messages WHERE agent_id = ?").run(agentId);
    });
  }
}
