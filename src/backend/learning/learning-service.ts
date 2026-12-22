import { randomUUID } from "node:crypto";
import type {
  ConversationMemoryChange,
  LearningConflict,
  LearningDroppedChange,
  LearningDropReason,
  LearningEntityKind,
  LearningEvidence,
  LearningInstructionSplit,
  LearningOverview,
  LearningRefusal,
  LearningRegression,
  LearningResult,
  LearningRevision,
  LearningSettings,
  LearningSkillProposal,
  LearningUnsplitInstructions,
  UndoLearningInput,
} from "@marion/contracts/ipc";
import {
  LEARNING_HISTORY_LIMIT,
  LEARNING_REFUSALS,
  LEARNING_SKILL_PROPOSAL_LIMIT,
  learningAgentScope,
  learningScopeAgentId,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isString } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { Effect, Schema } from "effect";
import { type AgentSettingFacts, oppositeRules, settingConflict, textsContradict } from "./learning-contradictions";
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
  type ProposalDraft,
  promotionCandidates,
  REGRESSION_RULE,
  type ReviewDecision,
  type ReviewTrigger,
  refinedSkillInstructions,
  regressionVerdict,
  repeatedFailure,
  shouldReview,
  skillProposalLesson,
  validSkillRefinement,
} from "./learning-rules";
import {
  type ChatSearchHit,
  type ChatSearchScope,
  chatScopeFilter,
  type IndexedChatMessage,
  indexedChannelId,
  type LearningStore,
  type StoredConflict,
  type StoredProposal,
  type StoredRevision,
} from "./learning-store";
import type { ItemVectorKind, SemanticRecall } from "./semantic-recall";
import { fusedRanking } from "./semantic-vectors";

const logger = createMarionLogger("learning");

export class LearningApplyFailed extends Schema.TaggedError<LearningApplyFailed>()("LearningApplyFailed", {
  reason: Schema.Literals([...LEARNING_REFUSALS, "busy"]),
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
  refineSkill(
    agentId: string,
    skillId: string,
    content: LearnedSkillContent,
  ): Effect.Effect<LearningEntityChange, LearningApplyFailed>;
}

interface LearnedSkillContent {
  readonly revision: number;
  readonly description: string;
  readonly instructions: string;
}

export interface LearningSettingsSource {
  settings(): LearningSettings;
  lastConsolidationAt(): number | null;
  consolidated(at: number): Effect.Effect<void>;
}

export interface LearningInstructionSplits {
  unsplit(): Effect.Effect<readonly LearningUnsplitInstructions[]>;
  list(): Effect.Effect<readonly LearningInstructionSplit[]>;
  undo(agentId: string): Effect.Effect<LearningResult>;
}

export interface LearningServiceOptions {
  store: LearningStore;
  targets: LearningTargets;
  instructionSplits?: LearningInstructionSplits;
  settings: LearningSettingsSource;
  redact(text: string): string;
  recall?: SemanticRecall;
  settingFacts?: (agentId: string) => AgentSettingFacts | null;
  universalSkillIds?: () => readonly string[];
  now?: () => number;
  newId?: () => string;
  changed?: () => void;
}

export interface SubmitSummary {
  applied: number;
  confirmed: number;
  waiting: number;
  dropped: LearningDropReason[];
}

export interface ChatSearchInput {
  readonly agentId: string;
  readonly query: string;
  readonly limit: number;
  readonly scope?: ChatSearchScope;
  readonly visible?: (hit: IndexedChatMessage) => boolean;
}

export interface ChatSearchResult extends ChatSearchHit {
  readonly channelId: string | null;
}

export interface ReviewGateInput {
  readonly trigger: ReviewTrigger;
  readonly agentId: string;
  readonly lastMessageAt: number;
  readonly ownerMessagesSinceReview: number;
  readonly busy: boolean;
}

const PENDING_EXPIRY_MS = 30 * 24 * 60 * 60_000;
const CHAT_CANDIDATES = 40;
const SNIPPET_CHARACTERS = 160;
const CONFLICT_LIST_LIMIT = 50;
const MEMORY_TARGETS: ReadonlySet<KnownItem["target"]> = new Set(["memory", "lesson"]);
const MEANING_SIMILARITY = 0.9;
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

const DROP_REASONS = {
  missing: "unknown_target",
  decided: "failed",
  locked: "locked_rule",
  conflict: "failed",
  failed: "failed",
  empty: "empty",
  full: "full",
  "too-long": "too_long",
} as const satisfies Record<LearningRefusal, LearningDropReason>;

function emptySummary(): SubmitSummary {
  return { applied: 0, confirmed: 0, waiting: 0, dropped: [] };
}

export class LearningService {
  readonly #options: LearningServiceOptions;
  readonly #settling = new Set<string>();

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
      logger.warn("Could not tell the windows that Learning changed.", { error });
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
    const changed = this.#options.store.indexChatMessages(this.#redactedMessages(messages));
    if (changed > 0) this.#options.recall?.nudge();
    return changed;
  }

  indexChannel(channelId: string, messages: readonly IndexedChatMessage[], throughSequence: number): number {
    const changed = this.#options.store.indexChannelMessages(
      channelId,
      this.#redactedMessages(messages),
      throughSequence,
    );
    if (changed > 0) this.#options.recall?.nudge();
    return changed;
  }

  channelCursor(channelId: string): number {
    return this.#options.store.channelCursor(channelId);
  }

  forgetChannel(channelId: string): void {
    this.#options.store.forgetChannel(channelId);
  }

  indexedChannels(): string[] {
    return this.#options.store.indexedChannels();
  }

  #redactedMessages(messages: readonly IndexedChatMessage[]): IndexedChatMessage[] {
    const redact = this.#options.redact;
    return messages
      .filter((message) => message.text.trim().length > 0)
      .map((message) => ({ ...message, text: redact(message.text) }));
  }

  readonly searchChat = Effect.fn("Learning.searchChat")(function* (this: LearningService, input: ChatSearchInput) {
    const store = this.#options.store;
    const redact = this.#options.redact;
    const scope = input.scope ?? { agentId: input.agentId, channelIds: [], directAgentIds: [] };
    const words = store.searchChat(scope, input.query, CHAT_CANDIDATES);
    const recall = this.#options.recall;
    const query = recall ? yield* recall.queryVector(input.query) : null;
    const near = recall && query ? recall.nearestChat(chatScopeFilter(scope), query, CHAT_CANDIDATES) : [];
    const ranked = fusedRanking([words.map((hit) => hit.key), near.map((hit) => hit.id)], CHAT_CANDIDATES);
    const found = new Map(words.map((hit) => [hit.key, hit]));
    const extra = store.chatMessages(
      scope,
      ranked.filter((key) => !found.has(key)),
    );
    const results: ChatSearchResult[] = [];
    for (const key of ranked) {
      if (results.length >= input.limit) break;
      const hit = found.get(key);
      const message = hit ?? extra.get(key);
      if (!message) continue;
      if (input.visible && !input.visible(message)) {
        if (indexedChannelId(message.agentId) !== null) store.forgetChatMessage(key);
        continue;
      }
      const snippet = hit?.snippet ?? message.text.slice(0, SNIPPET_CHARACTERS);
      results.push({
        ...message,
        text: redact(message.text),
        snippet: redact(snippet),
        channelId: indexedChannelId(message.agentId),
      });
    }
    return results;
  }).bind(this);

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
    const edits = [
      ...store.uncheckedAutoEdits(learningAgentScope(agentId)).map((proposal) => ({ proposal, sampled: agentId })),
      ...store.uncheckedAutoEdits("universal").map((proposal) => ({ proposal, sampled: null })),
    ];
    for (const { proposal, sampled } of edits) {
      const editedAt = Date.parse(proposal.decidedAt ?? proposal.createdAt);
      if (!Number.isFinite(editedAt)) continue;
      const before = store.outcomesBefore(
        sampled,
        editedAt,
        editedAt - REGRESSION_RULE.baselineWindowMs,
        REGRESSION_RULE.sampleTurns,
      );
      const after = store.outcomesAfter(sampled, editedAt, REGRESSION_RULE.sampleTurns);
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
      if (regression) reverted.push(regression);
    }
    if (reverted.length > 0) this.#changed();
    return reverted;
  }).bind(this);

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
        store.markRolledBackProposal(revision.proposalId, at);
    }
    return true;
  }).bind(this);

  readonly overview = Effect.fn("Learning.overview")(function* (this: LearningService) {
    const store = this.#options.store;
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
    const dropped = store.dropped(LEARNING_HISTORY_LIMIT).map(
      ({ proposal, reason, at }): LearningDroppedChange => ({
        proposalId: proposal.id,
        scope: proposal.scope,
        target: proposal.target,
        operation: proposal.operation,
        text: proposal.text,
        reason,
        droppedAt: at,
      }),
    );
    const splits = this.#options.instructionSplits;
    const overview: LearningOverview = {
      settings: this.#options.settings.settings(),
      history,
      dropped,
      instructionSplits: splits ? [...(yield* splits.list())] : [],
      unsplitInstructions: splits ? [...(yield* splits.unsplit())] : [],
      regressions,
      conflicts: store.conflicts(CONFLICT_LIST_LIMIT).map((conflict) => this.#conflictView(conflict)),
      skillProposals: store.oldestWaitingSkillRefinements(LEARNING_SKILL_PROPOSAL_LIMIT).map(
        (refinement): LearningSkillProposal => ({
          proposalId: refinement.proposalId,
          agentId: refinement.agentId,
          skillId: refinement.skillId,
          skillName: refinement.skillName,
          universal: refinement.universal,
          beforeText: refinement.beforeInstructions,
          afterText: refinement.afterInstructions,
          createdAt: refinement.createdAt,
        }),
      ),
    };
    return overview;
  }).bind(this);

  #conflictView(conflict: StoredConflict): LearningConflict {
    const revision = conflict.proposalId ? this.#options.store.revisionsOfProposal(conflict.proposalId)[0] : undefined;
    return {
      id: conflict.id,
      scope: conflict.scope,
      kind: conflict.kind,
      method: conflict.method,
      keptText: conflict.keptText,
      markedText: conflict.markedText,
      retired: conflict.action === "retired",
      revisionId: revision?.id ?? null,
      restoredAt: revision?.rolledBackAt ?? null,
      detectedAt: conflict.detectedAt,
    };
  }

  readonly submit = Effect.fn("Learning.submit")(function* (
    this: LearningService,
    drafts: readonly ProposalDraft[],
    evidence: readonly LearningEvidence[],
    options: { readonly batchId?: string; readonly limit?: number } = {},
  ) {
    const summary = emptySummary();
    if (drafts.length === 0) return summary;
    const batchId = options.batchId ?? this.#id();
    const redact = this.#options.redact;
    const batch = new Set<string>();
    for (const raw of drafts.slice(0, options.limit ?? LEARNING_LIMITS.proposalsPerReview)) {
      const draft: ProposalDraft = { ...raw, text: redact(raw.text), reason: redact(raw.reason) };
      const proposal: StoredProposal = {
        id: this.#id(),
        batchId,
        scope: draft.scope,
        target: draft.target,
        operation: draft.operation,
        targetId: draft.targetId,
        text: draft.text.trim().slice(0, LEARNING_LIMITS.proposalTextCharacters),
        reason: draft.reason.trim().slice(0, LEARNING_LIMITS.proposalReasonCharacters),
        evidence: [...evidence],
        relatedIds: [...draft.relatedIds],
        signal: draft.signal,
        durability: draft.durability,
        confidence: confidenceFor(draft.signal),
        fingerprint: "",
        status: "pending",
        createdAt: this.#iso(),
        decidedAt: null,
        ...(draft.inclusion === undefined ? {} : { inclusion: draft.inclusion }),
        ...(draft.site === undefined || draft.site === null ? {} : { site: draft.site }),
      };
      yield* this.#settle(proposal, batch, summary, true);
    }
    this.#changed();
    return summary;
  }).bind(this);

  readonly settlePending = Effect.fn("Learning.settlePending")(function* (this: LearningService) {
    const summary = emptySummary();
    const store = this.#options.store;
    if (!this.enabled()) return summary;
    const pending = store.pending().filter((proposal) => {
      const agentId = learningScopeAgentId(proposal.scope);
      return !this.#settling.has(proposal.id) && (agentId === null || this.enabled(agentId));
    });
    if (pending.length === 0) return summary;
    const batch = new Set<string>();
    const oldest = this.#now() - PENDING_EXPIRY_MS;
    for (const proposal of pending) {
      if (this.#settling.has(proposal.id)) continue;
      if (Date.parse(proposal.createdAt) < oldest) {
        this.#drop(proposal, "expired", summary);
        continue;
      }
      if (proposal.target === "skill" && summary.waiting > 0) {
        summary.waiting += 1;
        continue;
      }
      yield* this.#settle(proposal, batch, summary, false);
    }
    logger.info("Decided the learned changes that were open.", {
      applied: summary.applied,
      confirmed: summary.confirmed,
      dropped: summary.dropped.length,
      waiting: summary.waiting,
    });
    this.#changed();
    return summary;
  }).bind(this);

  #drop(proposal: StoredProposal, reason: LearningDropReason, summary: SubmitSummary): void {
    this.#options.store.drop(proposal.id, reason, this.#iso());
    summary.dropped.push(reason);
  }

  #settle(draft: StoredProposal, batch: Set<string>, summary: SubmitSummary, isNew: boolean): Effect.Effect<void> {
    return Effect.suspend(() => {
      this.#settling.add(draft.id);
      return this.#decide(draft, batch, summary, isNew);
    }).pipe(Effect.ensuring(Effect.sync(() => this.#settling.delete(draft.id))));
  }

  readonly #decide = Effect.fn("Learning.decide")(function* (
    this: LearningService,
    draft: StoredProposal,
    batch: Set<string>,
    summary: SubmitSummary,
    isNew: boolean,
  ) {
    const store = this.#options.store;
    const known = yield* this.#options.targets.known();
    const verdict = judgeProposal(draft, known, batch, store.regressedFingerprints());
    if (verdict.kind === "duplicate") {
      if (!isNew) store.forgetProposal(draft.id);
      return;
    }
    batch.add(verdict.fingerprint);
    const item = verdict.kind === "confirm" ? known.find((candidate) => candidate.id === verdict.itemId) : undefined;
    const proposal: StoredProposal = {
      ...draft,
      fingerprint: verdict.fingerprint,
      ...(item
        ? {
            operation: "confirm",
            targetId: item.id,
            text: item.text.slice(0, LEARNING_LIMITS.proposalTextCharacters),
          }
        : {}),
    };
    if (isNew) store.insertProposal(proposal);
    else store.reviseProposal(proposal);
    if (verdict.kind === "blocked") return this.#drop(proposal, verdict.reason, summary);
    if (item) {
      store.markApplied(proposal.id, this.#iso());
      yield* this.#confirm(proposal, item);
      summary.confirmed += 1;
      return;
    }
    if (proposal.target === "skill") {
      const refusal = yield* this.#skillRefusal(proposal);
      if (refusal === "owner_item" && (yield* this.#proposeSkillChange(proposal))) {
        summary.waiting += 1;
        return;
      }
      if (refusal) return this.#drop(proposal, refusal, summary);
    }
    const failure = yield* this.#apply(proposal, known).pipe(
      Effect.map((changes) => ({ changes })),
      Effect.catch((error) => Effect.succeed(error)),
    );
    if ("changes" in failure) {
      store.markApplied(proposal.id, this.#iso());
      summary.applied += 1;
      yield* this.#resolveConflicts(failure.changes, proposal.signal);
      return;
    }
    if (failure.reason === "busy") {
      summary.waiting += 1;
      return;
    }
    logger.warn("Could not apply a learned change.", { reason: failure.reason, error: failure.cause });
    this.#drop(proposal, DROP_REASONS[failure.reason], summary);
  }).bind(this);

  readonly #proposeSkillChange = Effect.fn("Learning.proposeSkillChange")(function* (
    this: LearningService,
    proposal: StoredProposal,
  ) {
    const agentId = learningScopeAgentId(proposal.scope);
    const settings = this.#options.settings.settings();
    if (!settings.skillProposals || agentId === null || proposal.targetId === null || proposal.operation !== "update")
      return false;
    const lesson = skillProposalLesson(proposal.text);
    if (!lesson || isLockedRule(lesson)) return false;
    const current = yield* this.#options.targets.skill(proposal.targetId);
    if (!current) return false;
    const after = refinedSkillInstructions(current.instructions, lesson);
    if (after === null) return false;
    this.#options.store.saveSkillRefinement({
      proposalId: proposal.id,
      agentId,
      skillId: proposal.targetId,
      skillName: proposal.text.split("\n")[0]?.trim().slice(0, 200) || proposal.targetId,
      universal: this.#options.universalSkillIds?.().includes(proposal.targetId) ?? false,
      baseRevision: current.revision,
      description: current.description,
      beforeInstructions: current.instructions,
      afterInstructions: after,
      decision: "waiting",
      decidedAt: null,
      createdAt: proposal.createdAt,
    });
    logger.info("Kept a skill change for the owner to check.", { proposalId: proposal.id });
    return true;
  }).bind(this);

  readonly decideSkillProposal = Effect.fn("Learning.decideSkillProposal")(function* (
    this: LearningService,
    proposalId: string,
    accept: boolean,
  ) {
    const store = this.#options.store;
    const refinement = store.skillRefinement(proposalId);
    if (!refinement) return { ok: false, reason: "missing" } satisfies LearningResult;
    if (refinement.decision !== "waiting") return { ok: false, reason: "decided" } satisfies LearningResult;
    const at = this.#iso();
    if (!accept) {
      store.decideSkillRefinement(proposalId, "declined", "rejected", at);
      this.#changed();
      return { ok: true } satisfies LearningResult;
    }
    const proposal = store.proposal(proposalId);
    if (
      !proposal ||
      !validSkillRefinement(refinement.beforeInstructions, refinement.afterInstructions, proposal.text)
    ) {
      store.decideSkillRefinement(proposalId, "declined", "blocked", at);
      this.#changed();
      return { ok: false, reason: "locked" } satisfies LearningResult;
    }
    const current = yield* this.#options.targets.skill(refinement.skillId);
    if (!current) {
      store.decideSkillRefinement(proposalId, "stale", "expired", at);
      this.#changed();
      return { ok: false, reason: "missing" } satisfies LearningResult;
    }
    if (current.revision !== refinement.baseRevision || current.instructions !== refinement.beforeInstructions) {
      store.decideSkillRefinement(proposalId, "stale", "expired", at);
      this.#changed();
      return { ok: false, reason: "conflict" } satisfies LearningResult;
    }
    const change = yield* this.#options.targets
      .refineSkill(refinement.agentId, refinement.skillId, {
        revision: current.revision,
        description: current.description,
        instructions: refinement.afterInstructions,
      })
      .pipe(Effect.result);
    if (change._tag === "Failure") {
      logger.warn("Could not save an accepted skill change.", { reason: change.failure.reason });
      return { ok: false, reason: "failed" } satisfies LearningResult;
    }
    store.insertRevisions([
      {
        id: this.#id(),
        proposalId,
        entityKind: "skill",
        entityId: refinement.skillId,
        before: change.success.before,
        after: change.success.after,
        appliedAt: at,
        rolledBackAt: null,
      },
    ]);
    store.decideSkillRefinement(proposalId, "accepted", "applied", at);
    this.#changed();
    return { ok: true } satisfies LearningResult;
  }).bind(this);

  readonly #resolveConflicts = Effect.fn("Learning.resolveConflicts")(function* (
    this: LearningService,
    changes: readonly LearningEntityChange[],
    signal: StoredProposal["signal"],
  ) {
    const changed = changes.filter(
      (change) => change.after !== null && change.entityKind !== "skill" && isString(change.after.text),
    );
    if (changed.length === 0) return;
    const known = yield* this.#options.targets.known();
    for (const change of changed) {
      const item = known.find((candidate) => candidate.id === change.entityId);
      if (!item || !MEMORY_TARGETS.has(item.target)) continue;
      yield* this.#conflictsOf(item, known, { ownerStatement: signal === "explicit" || signal === "correction" });
    }
  }).bind(this);

  readonly #conflictsOf = Effect.fn("Learning.conflictsOf")(function* (
    this: LearningService,
    item: KnownItem,
    known: readonly KnownItem[],
    mode: { readonly ownerStatement: boolean } | "flag-only",
  ) {
    const store = this.#options.store;
    for (const other of known) {
      if (other.id === item.id || !MEMORY_TARGETS.has(other.target)) continue;
      if (other.scope !== item.scope && other.scope !== "universal" && item.scope !== "universal") continue;
      const method = textsContradict(item.text, other.text)
        ? "rule"
        : this.#similar(item, other) && oppositeRules(item.text, other.text)
          ? "meaning"
          : null;
      if (!method || store.knowsConflict(item.id, other.id)) continue;
      const newerWins = mode !== "flag-only" && (item.ownerWritten || mode.ownerStatement || !other.ownerWritten);
      const kept = newerWins ? item : other;
      const marked = newerWins ? other : item;
      const retire =
        mode !== "flag-only" &&
        method === "rule" &&
        kept.scope === marked.scope &&
        !marked.locked &&
        !isLockedRule(marked.text) &&
        !isLockedRule(kept.text);
      const proposalId = retire ? yield* this.#retireConflicting(marked, kept) : null;
      store.saveConflict({
        id: this.#id(),
        scope: item.scope,
        kind: "memory",
        method,
        keptId: kept.id,
        keptText: kept.text,
        markedId: marked.id,
        markedText: marked.text,
        action: proposalId ? "retired" : "flagged",
        proposalId,
        detectedAt: this.#iso(),
      });
      logger.info("Found two memories that do not agree.", { method, retired: proposalId !== null });
    }
    const agentId = learningScopeAgentId(item.scope);
    if (agentId === null) return;
    const facts = this.#options.settingFacts?.(agentId) ?? null;
    const setting = facts ? settingConflict(item.text, facts) : null;
    if (facts && setting && !store.knowsConflict(`setting:${agentId}:${setting}`, item.id))
      store.saveConflict({
        id: this.#id(),
        scope: item.scope,
        kind: "setting",
        method: "rule",
        keptId: `setting:${agentId}:${setting}`,
        keptText: (setting === "model" ? facts.model : facts.effort) ?? "",
        markedId: item.id,
        markedText: item.text,
        action: "flagged",
        proposalId: null,
        detectedAt: this.#iso(),
      });
    for (const skill of known) {
      if (skill.target !== "skill" || skill.scope !== item.scope) continue;
      if (store.knowsConflict(skill.id, item.id)) continue;
      const content = yield* this.#options.targets.skill(skill.id);
      const text = [skill.text, content?.instructions ?? ""].join("\n");
      if (!textsContradict(item.text, text)) continue;
      store.saveConflict({
        id: this.#id(),
        scope: item.scope,
        kind: "skill",
        method: "rule",
        keptId: skill.id,
        keptText: skill.text,
        markedId: item.id,
        markedText: item.text,
        action: "flagged",
        proposalId: null,
        detectedAt: this.#iso(),
      });
    }
  }).bind(this);

  #similar(left: KnownItem, right: KnownItem): boolean {
    const recall = this.#options.recall;
    if (!recall) return false;
    const kindOf = (item: KnownItem): ItemVectorKind =>
      item.scope === "universal" ? "universal-memory" : "agent-memory";
    const score = recall.similarity(kindOf(left), left.id, kindOf(right), right.id);
    return score !== null && score >= MEANING_SIMILARITY;
  }

  readonly #retireConflicting = Effect.fn("Learning.retireConflicting")(function* (
    this: LearningService,
    marked: KnownItem,
    kept: KnownItem,
  ) {
    const store = this.#options.store;
    const at = this.#iso();
    const proposal: StoredProposal = {
      id: this.#id(),
      batchId: this.#id(),
      scope: marked.scope,
      target: marked.target,
      operation: "retire",
      targetId: marked.id,
      text: "",
      reason: this.#options
        .redact(`It does not agree with: ${kept.text}`)
        .slice(0, LEARNING_LIMITS.proposalReasonCharacters),
      evidence: [],
      relatedIds: [kept.id],
      signal: "correction",
      durability: "durable",
      confidence: confidenceFor("correction"),
      fingerprint: `conflict|${marked.id}|${kept.id}`,
      status: "pending",
      createdAt: at,
      decidedAt: null,
    };
    store.insertProposal(proposal);
    const known = yield* this.#options.targets.known();
    const applied = yield* this.#apply(proposal, known).pipe(Effect.result);
    if (applied._tag === "Failure") {
      store.drop(proposal.id, DROP_REASONS[applied.failure.reason === "busy" ? "failed" : applied.failure.reason], at);
      return null;
    }
    store.markApplied(proposal.id, at);
    return proposal.id;
  }).bind(this);

  readonly #skillRefusal = Effect.fn("Learning.skillRefusal")(function* (
    this: LearningService,
    proposal: StoredProposal,
  ): Effect.fn.Return<LearningDropReason | null> {
    if (learningScopeAgentId(proposal.scope) === null) return "locked_rule";
    if (proposal.targetId === null) return proposal.operation === "add" ? null : "unknown_target";
    return (yield* this.#learningOwnsSkill(proposal.targetId)) ? null : "owner_item";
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
    yield* this.#resolveConflicts(
      recorded
        .filter((change) => change.action !== "forgotten")
        .map((change) => ({
          entityKind: "agent-memory" as const,
          entityId: change.memoryId,
          before: null,
          after: { text: change.text },
        })),
      "explicit",
    );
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
    const current = (yield* this.#options.targets.known()).filter((item) => MEMORY_TARGETS.has(item.target));
    for (const item of current) yield* this.#conflictsOf(item, current, "flag-only");
    yield* this.#options.settings.consolidated(now);
    return summary;
  }).bind(this);
}
