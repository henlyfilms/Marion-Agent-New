import { randomUUID } from "node:crypto";
import type {
  ConversationMemoryChange,
  DecideLearningInput,
  LearningEntityKind,
  LearningEvidence,
  LearningInstructionSplit,
  LearningOverview,
  LearningProposal,
  LearningRefusal,
  LearningRegression,
  LearningResult,
  LearningRevision,
  LearningSettings,
  UndoLearningInput,
} from "@marion/contracts/ipc";
import {
  LEARNING_HISTORY_LIMIT,
  LEARNING_LIST_LIMIT,
  LEARNING_REFUSALS,
  learningAgentScope,
  learningScopeAgentId,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { Effect, Schema } from "effect";
import {
  confidenceFor,
  dayKey,
  expiresAt,
  isLessonText,
  isLockedRule,
  judgeProposal,
  type KnownItem,
  LEARNING_LIMITS,
  mergeCandidates,
  needsOwnerApproval,
  overCap,
  type ProposalDraft,
  promotionCandidates,
  REGRESSION_RULE,
  type ReviewDecision,
  type ReviewTrigger,
  regressionVerdict,
  repeatedFailure,
  shouldReview,
} from "./learning-rules";
import type {
  ChatSearchHit,
  IndexedChatMessage,
  LearningAppliedBy,
  LearningStore,
  StoredProposal,
  StoredRevision,
} from "./learning-store";

const logger = createMarionLogger("learning");

export class LearningApplyFailed extends Schema.TaggedError<LearningApplyFailed>()("LearningApplyFailed", {
  reason: Schema.Literals(LEARNING_REFUSALS),
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface LearningEntityChange {
  readonly entityKind: LearningEntityKind;
  readonly entityId: string;
  readonly before: DynamicRecord | null;
  readonly after: DynamicRecord | null;
}

export interface LearningTargets {
  known(): Effect.Effect<readonly KnownItem[]>;
  apply(
    proposal: StoredProposal,
    known: readonly KnownItem[],
  ): Effect.Effect<readonly LearningEntityChange[], LearningApplyFailed>;
  restore(revision: StoredRevision): Effect.Effect<void, LearningApplyFailed>;
  confirm(item: KnownItem): Effect.Effect<LearningEntityChange | null, LearningApplyFailed>;
  skill(skillId: string): Effect.Effect<LearnedSkillContent | null>;
}

interface LearnedSkillContent {
  readonly description: string;
  readonly instructions: string;
}

export interface LearningSettingsSource {
  settings(): LearningSettings;
  lastConsolidationAt(): number | null;
  consolidated(at: number): Effect.Effect<void>;
}

export interface LearningInstructionSplits {
  list(): Effect.Effect<readonly LearningInstructionSplit[]>;
  undo(agentId: string): Effect.Effect<LearningResult>;
}

export interface LearningServiceOptions {
  store: LearningStore;
  targets: LearningTargets;
  instructionSplits?: LearningInstructionSplits;
  settings: LearningSettingsSource;
  redact(text: string): string;
  now?: () => number;
  newId?: () => string;
  changed?: () => void;
  regressed?: (notice: LearningRegressionNotice) => void;
  fullAccess?: () => boolean;
}

export interface SubmitSummary {
  queued: number;
  applied: number;
  confirmed: number;
  blocked: number;
}

export interface ChatSearchInput {
  readonly agentId: string;
  readonly query: string;
  readonly limit: number;
}

export interface LearningRegressionNotice {
  readonly agentId: string;
  readonly regression: LearningRegression;
}

export interface ReviewGateInput {
  readonly trigger: ReviewTrigger;
  readonly agentId: string;
  readonly lastMessageAt: number;
  readonly ownerMessagesSinceReview: number;
  readonly busy: boolean;
}

const PENDING_EXPIRY_MS = 30 * 24 * 60 * 60_000;
const OUTCOME_RETENTION_MS = 60 * 24 * 60 * 60_000;
const REGRESSION_LIST_LIMIT = 50;

function textOf(record: DynamicRecord | null): string | null {
  if (!record) return null;
  return isString(record.text) ? record.text : isString(record.description) ? record.description : null;
}

function entityKindFor(proposal: Pick<StoredProposal, "scope" | "target">): LearningEntityKind {
  if (proposal.target === "skill") return "skill";
  return proposal.scope === "universal" ? "universal-memory" : "agent-memory";
}

export class LearningService {
  readonly #options: LearningServiceOptions;
  readonly #deciding = new Set<string>();

  constructor(options: LearningServiceOptions) {
    this.#options = options;
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  #iso(at = this.#now()): string {
    return new Date(at).toISOString();
  }

  #id(): string {
    return this.#options.newId?.() ?? randomUUID();
  }

  #changed(): void {
    try {
      this.#options.changed?.();
    } catch (error) {
      logger.warn("Could not tell the windows that the learning queue changed.", { error });
    }
  }

  enabled(agentId?: string): boolean {
    const settings = this.#options.settings.settings();
    return settings.enabled && (agentId === undefined || !settings.agentsOff.includes(agentId));
  }

  learnEveryTurn(): boolean {
    const settings = this.#options.settings.settings();
    return settings.enabled && settings.learnEveryTurn;
  }

  gate(input: ReviewGateInput): ReviewDecision {
    const now = this.#now();
    const settings = this.#options.settings.settings();
    const state = this.#options.store.reviewState(input.agentId);
    return shouldReview({
      trigger: input.trigger,
      enabled: settings.enabled,
      agentEnabled: this.enabled(input.agentId),
      learnEveryTurn: settings.learnEveryTurn,
      now,
      lastMessageAt: input.lastMessageAt,
      ownerMessagesSinceReview: input.ownerMessagesSinceReview,
      lastReviewAt: state.lastReviewAt,
      lastFailureAt: state.lastFailureAt,
      reviewsToday: this.#options.store.reviewsOn(dayKey(now)),
      busy: input.busy,
      pendingApproval: this.#options.store.pendingCount(input.agentId) > 0,
    });
  }

  reviewStarted(agentId: string): void {
    const now = this.#now();
    this.#options.store.markReviewStarted(agentId, now, dayKey(now));
  }

  reviewFailed(agentId: string): void {
    this.#options.store.markReviewFailed(agentId, this.#now());
  }

  recordFailures(agentId: string, fingerprints: readonly string[]): boolean {
    const now = this.#now();
    let repeated = false;
    for (const print of new Set(fingerprints)) {
      const times = this.#options.store.recordFailure(
        agentId,
        print,
        now,
        now - LEARNING_LIMITS.repeatedFailureWindowMs,
        LEARNING_LIMITS.repeatedFailures * 4,
      );
      if (repeatedFailure(times, now)) repeated = true;
    }
    return repeated;
  }

  forgetAgent(agentId: string): void {
    this.#options.store.forgetAgent(agentId);
  }

  indexChat(messages: readonly IndexedChatMessage[]): number {
    const redact = this.#options.redact;
    return this.#options.store.indexChatMessages(
      messages
        .filter((message) => message.text.trim().length > 0)
        .map((message) => ({ ...message, text: redact(message.text) })),
    );
  }

  searchChat(input: ChatSearchInput): ChatSearchHit[] {
    const redact = this.#options.redact;
    return this.#options.store
      .searchChat(input.agentId, input.query, input.limit)
      .map((hit) => ({ ...hit, text: redact(hit.text), snippet: redact(hit.snippet) }));
  }

  readonly recordTurnOutcome = Effect.fn("Learning.recordTurnOutcome")(function* (
    this: LearningService,
    agentId: string,
    failed: boolean,
  ) {
    const now = this.#now();
    const store = this.#options.store;
    store.recordTurnOutcome(agentId, now, failed);
    store.pruneTurnOutcomes(now - OUTCOME_RETENTION_MS);
    return yield* this.checkRegressions(agentId);
  }).bind(this);

  readonly checkRegressions = Effect.fn("Learning.checkRegressions")(function* (
    this: LearningService,
    agentId: string,
  ) {
    const store = this.#options.store;
    const now = this.#now();
    const reverted: LearningRegression[] = [];
    for (const proposal of store.uncheckedAutoEdits(learningAgentScope(agentId))) {
      const editedAt = Date.parse(proposal.decidedAt ?? proposal.createdAt);
      if (!Number.isFinite(editedAt)) continue;
      const before = store.outcomesBefore(
        agentId,
        editedAt,
        editedAt - REGRESSION_RULE.baselineWindowMs,
        REGRESSION_RULE.sampleTurns,
      );
      const after = store.outcomesAfter(agentId, editedAt, REGRESSION_RULE.sampleTurns);
      const verdict = regressionVerdict({ before, after, ageMs: now - editedAt });
      if (verdict === "wait") continue;
      const counts = {
        proposalId: proposal.id,
        beforeTurns: before.length,
        beforeFailures: before.filter(Boolean).length,
        afterTurns: after.length,
        afterFailures: after.filter(Boolean).length,
        checkedAt: this.#iso(now),
      };
      if (verdict !== "regressed") {
        store.saveEditCheck({ ...counts, verdict });
        continue;
      }
      const open = store.revisionsOfProposal(proposal.id).filter((revision) => revision.rolledBackAt === null);
      const restored = yield* this.#rollBack(open);
      store.saveEditCheck({ ...counts, verdict: restored ? "reverted" : "revert_failed" });
      if (restored)
        logger.info("Reverted a learned change because the agent failed more often after it.", {
          proposalId: proposal.id,
          agentId,
          beforeFailures: counts.beforeFailures,
          afterFailures: counts.afterFailures,
        });
      else
        logger.warn("Could not revert a learned change after the agent failed more often.", {
          proposalId: proposal.id,
          agentId,
        });
      const regression = this.#regressionView(proposal, store.editCheck(proposal.id));
      if (regression) {
        reverted.push(regression);
        this.#notifyRegression({ agentId, regression });
      }
    }
    if (reverted.length > 0) this.#changed();
    return reverted;
  }).bind(this);

  #notifyRegression(notice: LearningRegressionNotice): void {
    try {
      this.#options.regressed?.(notice);
    } catch (error) {
      logger.warn("Could not show the reverted learned change.", { error });
    }
  }

  #regressionView(proposal: StoredProposal, check: ReturnType<LearningStore["editCheck"]>): LearningRegression | null {
    if (!check || (check.verdict !== "reverted" && check.verdict !== "revert_failed")) return null;
    const revisions = this.#options.store.revisionsOfProposal(proposal.id);
    const first = revisions[0];
    return {
      proposalId: proposal.id,
      scope: proposal.scope,
      target: proposal.target,
      operation: proposal.operation,
      beforeText: first ? textOf(first.before) : null,
      afterText: first ? textOf(first.after) : proposal.text,
      beforeTurns: check.beforeTurns,
      beforeFailures: check.beforeFailures,
      afterTurns: check.afterTurns,
      afterFailures: check.afterFailures,
      reverted: check.verdict === "reverted",
      checkedAt: check.checkedAt,
    };
  }

  readonly #rollBack = Effect.fn("Learning.rollBack")(function* (
    this: LearningService,
    revisions: readonly StoredRevision[],
  ) {
    const store = this.#options.store;
    for (const revision of [...revisions].reverse()) {
      const restored = yield* this.#options.targets.restore(revision).pipe(
        Effect.as(true),
        Effect.catch((failure) =>
          Effect.sync(() => {
            logger.warn("Could not undo a learning change.", { reason: failure.reason });
            return false;
          }),
        ),
      );
      if (!restored) return false;
      const at = this.#iso();
      store.markRolledBack(revision.id, at);
      if (revision.before === null) store.forgetProvenance(revision.entityKind, revision.entityId);
      if (store.revisionsOfProposal(revision.proposalId).every((each) => each.rolledBackAt !== null))
        store.decide(revision.proposalId, "rolled_back", at);
    }
    return true;
  }).bind(this);

  pendingCount(): number {
    return this.#options.store.pendingCount() + this.#options.store.unseenRegressions();
  }

  readonly overview = Effect.fn("Learning.overview")(function* (this: LearningService) {
    const store = this.#options.store;
    const known = yield* this.#options.targets.known();
    const texts = new Map(known.map((item) => [item.id, item.text]));
    const pending: LearningProposal[] = store.pending(LEARNING_LIST_LIMIT).map((proposal) => ({
      ...this.#view(proposal),
      beforeText: proposal.targetId === null ? null : (texts.get(proposal.targetId) ?? null),
    }));
    const history: LearningRevision[] = store.history(LEARNING_HISTORY_LIMIT).map(({ revision, proposal }) => ({
      id: revision.id,
      proposalId: proposal.id,
      batchId: proposal.batchId,
      scope: proposal.scope,
      target: proposal.target,
      operation: proposal.operation,
      entityKind: revision.entityKind,
      entityId: revision.entityId,
      beforeText: textOf(revision.before),
      afterText: textOf(revision.after),
      appliedAt: revision.appliedAt,
      rolledBackAt: revision.rolledBackAt,
    }));
    const regressions = store.regressions(REGRESSION_LIST_LIMIT).flatMap(({ check, proposal }) => {
      const view = this.#regressionView(proposal, check);
      return view ? [view] : [];
    });
    const unseen = store.unseenRegressions();
    if (unseen > 0) store.markRegressionsSeen();
    const instructionSplits = this.#options.instructionSplits
      ? [...(yield* this.#options.instructionSplits.list())]
      : [];
    const overview: LearningOverview = {
      settings: this.#options.settings.settings(),
      pending,
      history,
      instructionSplits,
      regressions,
      pendingCount: store.pendingCount(),
    };
    if (unseen > 0) this.#changed();
    return overview;
  }).bind(this);

  #view(proposal: StoredProposal): LearningProposal {
    return {
      id: proposal.id,
      batchId: proposal.batchId,
      scope: proposal.scope,
      target: proposal.target,
      operation: proposal.operation,
      targetId: proposal.targetId,
      text: proposal.text,
      beforeText: null,
      reason: proposal.reason,
      evidence: proposal.evidence,
      relatedIds: proposal.relatedIds,
      signal: proposal.signal,
      durability: proposal.durability,
      confidence: proposal.confidence,
      status: proposal.status,
      createdAt: proposal.createdAt,
      decidedAt: proposal.decidedAt,
    };
  }

  readonly submit = Effect.fn("Learning.submit")(function* (
    this: LearningService,
    drafts: readonly ProposalDraft[],
    evidence: readonly LearningEvidence[],
    options: { readonly batchId?: string; readonly limit?: number } = {},
  ) {
    const summary: SubmitSummary = { queued: 0, applied: 0, confirmed: 0, blocked: 0 };
    if (drafts.length === 0) return summary;
    const batchId = options.batchId ?? this.#id();
    const store = this.#options.store;
    const redact = this.#options.redact;
    let known = yield* this.#options.targets.known();
    const pending = store.pendingFingerprints();
    const regressed = store.regressedFingerprints();
    for (const raw of drafts.slice(0, options.limit ?? LEARNING_LIMITS.proposalsPerReview)) {
      const draft: ProposalDraft = { ...raw, text: redact(raw.text), reason: redact(raw.reason) };
      const verdict = judgeProposal(draft, known, pending, regressed);
      if (verdict.kind === "duplicate_pending") continue;
      const createdAt = this.#iso();
      const base = {
        id: this.#id(),
        batchId,
        scope: draft.scope,
        target: draft.target,
        targetId: draft.targetId,
        text: draft.text.trim().slice(0, LEARNING_LIMITS.proposalTextCharacters),
        reason: draft.reason.trim().slice(0, LEARNING_LIMITS.proposalReasonCharacters),
        evidence: [...evidence],
        relatedIds: [...draft.relatedIds],
        signal: draft.signal,
        durability: draft.durability,
        confidence: confidenceFor(draft.signal),
        fingerprint: "fingerprint" in verdict ? verdict.fingerprint : "",
        createdAt,
        ...(draft.inclusion === undefined ? {} : { inclusion: draft.inclusion }),
        ...(draft.site === undefined || draft.site === null ? {} : { site: draft.site }),
      };
      if (verdict.kind === "blocked") {
        store.insertProposal({ ...base, operation: draft.operation, status: "blocked", decidedAt: createdAt });
        summary.blocked += 1;
        continue;
      }
      if (verdict.kind === "confirm") {
        const item = known.find((candidate) => candidate.id === verdict.itemId);
        if (!item) continue;
        const proposal: StoredProposal = {
          ...base,
          operation: "confirm",
          targetId: item.id,
          text: item.text.slice(0, LEARNING_LIMITS.proposalTextCharacters),
          status: "applied",
          decidedAt: createdAt,
        };
        store.insertProposal(proposal);
        yield* this.#confirm(proposal, item);
        summary.confirmed += 1;
        continue;
      }
      const proposal: StoredProposal = {
        ...base,
        operation: verdict.proposal.operation,
        text: verdict.proposal.text,
        reason: verdict.proposal.reason,
        status: "pending",
        decidedAt: null,
      };
      if (
        (proposal.operation === "add" || proposal.operation === "promote") &&
        overCap(known, proposal.scope, proposal.target)
      ) {
        store.insertProposal({ ...proposal, status: "blocked", decidedAt: createdAt });
        summary.blocked += 1;
        continue;
      }
      pending.add(proposal.fingerprint);
      const skillWithoutApproval = proposal.target === "skill" && (yield* this.#skillMayChange(proposal));
      if (!needsOwnerApproval(proposal, { ...this.#options.settings.settings(), skillWithoutApproval })) {
        store.insertProposal({ ...proposal, status: "applied", decidedAt: createdAt, appliedBy: "auto" });
        const applied = yield* this.#apply(proposal, known).pipe(
          Effect.as(true),
          Effect.catch((failure) =>
            Effect.sync(() => {
              store.decide(proposal.id, "blocked", this.#iso());
              logger.warn("Could not apply an explicit learning.", { reason: failure.reason });
              return false;
            }),
          ),
        );
        if (applied) {
          summary.applied += 1;
          known = yield* this.#options.targets.known();
        } else summary.blocked += 1;
        continue;
      }
      store.insertProposal(proposal);
      summary.queued += 1;
    }
    this.#changed();
    return summary;
  }).bind(this);

  readonly #skillMayChange = Effect.fn("Learning.skillMayChange")(function* (
    this: LearningService,
    proposal: StoredProposal,
  ) {
    if (this.#options.fullAccess?.() !== true) return false;
    if (learningScopeAgentId(proposal.scope) === null) return false;
    if (proposal.operation === "add") return proposal.targetId === null;
    if (proposal.operation !== "update" || proposal.targetId === null) return false;
    return yield* this.#learningOwnsSkill(proposal.targetId);
  }).bind(this);

  readonly #learningOwnsSkill = Effect.fn("Learning.ownsSkill")(function* (this: LearningService, skillId: string) {
    const revisions = this.#options.store.revisionsOfEntity("skill", skillId);
    const created = revisions.some((revision) => revision.before === null && revision.rolledBackAt === null);
    const last = revisions.at(-1);
    if (!created || !last) return false;
    const expected = last.rolledBackAt === null ? last.after : last.before;
    if (!expected || !isString(expected.description) || !isString(expected.instructions)) return false;
    const current = yield* this.#options.targets.skill(skillId);
    return (
      current !== null && current.description === expected.description && current.instructions === expected.instructions
    );
  }).bind(this);

  readonly #confirm = Effect.fn("Learning.confirm")(function* (
    this: LearningService,
    proposal: StoredProposal,
    item: KnownItem,
  ) {
    const store = this.#options.store;
    const change = yield* this.#options.targets
      .confirm(item)
      .pipe(Effect.catch(() => Effect.succeed<LearningEntityChange | null>(null)));
    const entityKind = entityKindFor({ scope: item.scope, target: item.target });
    const now = this.#now();
    const previous = store.provenance(entityKind, item.id);
    const durability = previous?.durability ?? proposal.durability;
    const until = expiresAt(durability, now);
    store.saveProvenance({
      entityKind,
      entityId: item.id,
      sourceProposalId: previous?.sourceProposalId ?? proposal.id,
      durability,
      lastConfirmedAt: this.#iso(now),
      sources: (previous?.sources ?? 1) + 1,
      expiresAt: until === null ? null : this.#iso(until),
    });
    const snapshot = { text: item.text };
    store.insertRevisions([
      {
        id: this.#id(),
        proposalId: proposal.id,
        entityKind: change?.entityKind ?? entityKind,
        entityId: change?.entityId ?? item.id,
        before: change?.before ?? snapshot,
        after: change?.after ?? snapshot,
        appliedAt: this.#iso(now),
        rolledBackAt: null,
      },
    ]);
  }).bind(this);

  readonly #apply = Effect.fn("Learning.apply")(function* (
    this: LearningService,
    proposal: StoredProposal,
    known: readonly KnownItem[],
  ) {
    const store = this.#options.store;
    const changes = yield* this.#options.targets.apply(proposal, known);
    const now = this.#now();
    const appliedAt = this.#iso(now);
    store.insertRevisions(
      changes.map((change) => ({
        id: this.#id(),
        proposalId: proposal.id,
        entityKind: change.entityKind,
        entityId: change.entityId,
        before: change.before,
        after: change.after,
        appliedAt,
        rolledBackAt: null,
      })),
    );
    for (const change of changes) {
      if (change.after === null) {
        store.forgetProvenance(change.entityKind, change.entityId);
        continue;
      }
      const previous = store.provenance(change.entityKind, change.entityId);
      const until = expiresAt(proposal.durability, now);
      store.saveProvenance({
        entityKind: change.entityKind,
        entityId: change.entityId,
        sourceProposalId: proposal.id,
        durability: proposal.durability,
        lastConfirmedAt: appliedAt,
        sources: (previous?.sources ?? 0) + 1,
        expiresAt: until === null ? null : this.#iso(until),
      });
    }
    return changes;
  }).bind(this);

  readonly decide = Effect.fn("Learning.decide")(function* (
    this: LearningService,
    input: DecideLearningInput,
    appliedBy: LearningAppliedBy = "owner",
  ) {
    const store = this.#options.store;
    const refuse = (reason: LearningRefusal): LearningResult => ({ ok: false, reason });
    const proposal = store.proposal(input.proposalId);
    if (!proposal) return refuse("missing");
    if (proposal.status !== "pending" || this.#deciding.has(proposal.id)) return refuse("decided");
    if (input.decision === "reject") {
      store.decide(proposal.id, "rejected", this.#iso());
      this.#changed();
      return { ok: true } satisfies LearningResult;
    }
    let edited = proposal;
    if (input.text !== undefined) {
      const text = this.#options.redact(input.text).trim().slice(0, LEARNING_LIMITS.proposalTextCharacters);
      if (!text && proposal.operation !== "retire") return refuse("empty");
      if (isLockedRule(text)) return refuse("locked");
      edited = { ...proposal, text };
    }
    this.#deciding.add(proposal.id);
    return yield* Effect.gen({ self: this }, function* () {
      const known = yield* this.#options.targets.known();
      const result = yield* this.#apply(edited, known).pipe(
        Effect.as<LearningResult>({ ok: true }),
        Effect.catch((failure) => Effect.succeed(refuse(failure.reason))),
      );
      if (result.ok) {
        store.decide(proposal.id, "applied", this.#iso(), edited.text === proposal.text ? undefined : edited.text);
        store.markAppliedBy(proposal.id, appliedBy);
      }
      this.#changed();
      return result;
    }).pipe(Effect.ensuring(Effect.sync(() => this.#deciding.delete(proposal.id))));
  }).bind(this);

  readonly saveWaitingMemories = Effect.fn("Learning.saveWaitingMemories")(function* (this: LearningService) {
    const settings = this.#options.settings.settings();
    if (!settings.autoSaveMemories && !settings.learnEveryTurn) return 0;
    const waiting = this.#options.store
      .pending(LEARNING_LIST_LIMIT)
      .filter((proposal) => !needsOwnerApproval(proposal, settings));
    let saved = 0;
    for (const proposal of waiting) {
      const result = yield* this.decide({ proposalId: proposal.id, decision: "approve" }, "auto");
      if (result.ok) saved += 1;
    }
    return saved;
  }).bind(this);

  readonly undo = Effect.fn("Learning.undo")(function* (this: LearningService, input: UndoLearningInput) {
    if ("instructionSplitAgentId" in input) {
      const splits = this.#options.instructionSplits;
      if (!splits) return { ok: false, reason: "missing" } satisfies LearningResult;
      const result = yield* splits.undo(input.instructionSplitAgentId);
      this.#changed();
      return result;
    }
    const store = this.#options.store;
    const revisions =
      "revisionId" in input
        ? [store.revision(input.revisionId)].filter((revision): revision is StoredRevision => revision !== null)
        : store.revisionsOfBatch(input.batchId);
    const open = revisions.filter((revision) => revision.rolledBackAt === null);
    if (open.length === 0)
      return { ok: false, reason: revisions.length === 0 ? "missing" : "decided" } satisfies LearningResult;
    const restored = yield* this.#rollBack(open);
    this.#changed();
    return restored
      ? ({ ok: true } satisfies LearningResult)
      : ({ ok: false, reason: "conflict" } satisfies LearningResult);
  }).bind(this);

  readonly recordExplicit = Effect.fn("Learning.recordExplicit")(function* (
    this: LearningService,
    agentId: string,
    turnId: string,
    changes: readonly ConversationMemoryChange[],
  ) {
    const recorded = changes.filter((change) => change.action !== "notChanged");
    if (recorded.length === 0) return;
    const store = this.#options.store;
    const batchId = this.#id();
    const at = this.#iso();
    for (const change of recorded) {
      const operation = change.action === "saved" ? "add" : change.action === "forgotten" ? "retire" : "update";
      const text = this.#options.redact(change.text).trim().slice(0, LEARNING_LIMITS.proposalTextCharacters);
      const proposal: StoredProposal = {
        id: this.#id(),
        batchId,
        scope: learningAgentScope(agentId),
        target: isLessonText(change.text) ? "lesson" : "memory",
        operation,
        targetId: change.memoryId,
        text,
        reason: "",
        evidence: [],
        relatedIds: [],
        signal: "explicit",
        durability: "durable",
        confidence: confidenceFor("explicit"),
        fingerprint: `explicit|${turnId}|${change.memoryId}`,
        status: "applied",
        createdAt: at,
        decidedAt: at,
      };
      store.insertProposal(proposal);
      const previous = change.previousText === undefined ? null : { text: this.#options.redact(change.previousText) };
      store.insertRevisions([
        {
          id: this.#id(),
          proposalId: proposal.id,
          entityKind: "agent-memory",
          entityId: change.memoryId,
          before: operation === "add" ? null : (previous ?? { text }),
          after: operation === "retire" ? null : { text },
          appliedAt: at,
          rolledBackAt: null,
        },
      ]);
      if (operation === "retire") store.forgetProvenance("agent-memory", change.memoryId);
      else
        store.saveProvenance({
          entityKind: "agent-memory",
          entityId: change.memoryId,
          sourceProposalId: proposal.id,
          durability: "durable",
          lastConfirmedAt: at,
          sources: (store.provenance("agent-memory", change.memoryId)?.sources ?? 0) + 1,
          expiresAt: null,
        });
    }
    this.#changed();
  }).bind(this);

  consolidationDue(): boolean {
    const settings = this.#options.settings.settings();
    if (!settings.enabled || !settings.consolidation) return false;
    const last = this.#options.settings.lastConsolidationAt();
    return last === null || this.#now() - last >= LEARNING_LIMITS.consolidationIntervalMs;
  }

  readonly consolidate = Effect.fn("Learning.consolidate")(function* (this: LearningService) {
    const store = this.#options.store;
    const now = this.#now();
    for (const stale of store.pendingOlderThan(this.#iso(now - PENDING_EXPIRY_MS)))
      store.decide(stale.id, "expired", this.#iso(now));
    const known = (yield* this.#options.targets.known()).filter((item) => {
      const agentId = learningScopeAgentId(item.scope);
      return agentId === null || this.enabled(agentId);
    });
    const drafts: ProposalDraft[] = [];
    for (const merge of mergeCandidates(known))
      drafts.push({
        scope: merge.scope,
        target: merge.target,
        operation: "merge",
        targetId: merge.keepId,
        relatedIds: merge.retireIds,
        text: merge.text,
        reason: "The same fact is saved more than once.",
        signal: "consolidation",
        durability: "durable",
      });
    for (const candidate of promotionCandidates(known))
      drafts.push({
        scope: "universal",
        target: candidate.fingerprint.startsWith("lesson|") ? "lesson" : "memory",
        operation: "promote",
        targetId: null,
        relatedIds: candidate.itemIds,
        text: candidate.text,
        reason: `${candidate.agentIds.length} agents keep this fact.`,
        signal: "consolidation",
        durability: "durable",
      });
    const texts = new Map(known.map((item) => [item.id, item]));
    for (const expired of store.expiredProvenance(this.#iso(now))) {
      const item = texts.get(expired.entityId);
      if (!item) {
        store.forgetProvenance(expired.entityKind, expired.entityId);
        continue;
      }
      drafts.push({
        scope: item.scope,
        target: item.target,
        operation: "retire",
        targetId: item.id,
        relatedIds: [],
        text: "",
        reason: expired.durability === "ephemeral" ? "Not confirmed in 48 hours." : "Not confirmed in 30 days.",
        signal: "expiry",
        durability: expired.durability,
      });
    }
    const summary = yield* this.submit(drafts, [], { limit: LEARNING_LIMITS.proposalsPerReview * 5 });
    yield* this.#options.settings.consolidated(now);
    return summary;
  }).bind(this);
}
