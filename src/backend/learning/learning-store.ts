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
} from "@openbot/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import {
  checkedColumn,
  databaseRow,
  databaseRows,
  optionalStringColumn,
  requiredNumberColumn,
  requiredStringColumn,
} from "../database/database-rows";
import { withTransaction } from "../database/sqlite-transaction";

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
  };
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
           durability, confidence, fingerprint, status, created_at, decided_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
}
