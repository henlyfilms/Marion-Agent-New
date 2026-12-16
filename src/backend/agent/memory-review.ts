import { randomUUID } from "node:crypto";
import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  type AgentModelOption,
  type AgentSummary,
  agentMemoryEnabled,
  type ConversationMessage,
  isContextResetMarker,
  learningAgentScope,
  SKILL_SUGGESTION_NAME_CHARACTERS,
  type SkillLearningMode,
  skillConversationEvent,
  skillConversationEventItemType,
  skillSuggestionItemType,
  skillSuggestionTarget,
} from "@marion/contracts/ipc";
import { createMarionLogger } from "@marion/logging";
import { Deferred, Effect, Exit, Fiber, Schema, Scope } from "effect";
import type { AgentClient } from "../agent-client";
import { learningRegressionMessage } from "../learning/learning-notice";
import {
  failureFingerprint,
  isLessonText,
  isLockedRule,
  isOwnerAcceptance,
  isOwnerCorrection,
  LEARNING_LIMITS,
  lessonText,
  type ProposalDraft,
  type ReviewTrigger,
  trimToBudget,
  truncateMiddle,
} from "../learning/learning-rules";
import type { LearningService } from "../learning/learning-service";
import type { LearnedSkillSnapshot } from "../learning/learning-targets";
import { LearningSkillRefused, skillProposalText } from "../learning/learning-targets";
import { normalizeMemorySite } from "../memory-store";
import { extractJsonObject } from "../structured-output";
import type { UserBrowsingLog, UserBrowsingStep } from "../user-browsing-log";
import type { AgentMemories } from "./agent-memories";
import { backgroundModel, withBackgroundEffort } from "./background-model";
import { memoryChangesMessage } from "./memory-changes-message";
import { conversationKey, type MemoryReviewCursors } from "./memory-review-cursors";
import {
  acceptedSuggestion,
  learningReviewRules,
  type MemoryReviewOperation,
  MemoryReviewResult,
  memoryReviewPrompt,
  type ReviewSkill,
  type SkillReviewInput,
  SkillReviewResult,
  type SkillReviewSuggestion,
} from "./memory-review-prompt";
import type { ProfileClients } from "./profile-clients";
import { type GenerationObserver, GenerationUsageLimitError, generateTextWithoutTools } from "./profile-generation";
import type { ProviderOperationFailed } from "./provider-runtime";
import {
  type LearnedSkillDraft,
  revisionKeepsSkill,
  type SkillLearner,
  SkillWriterResult,
  skillWriterPrompt,
  writerCanRevise,
} from "./skill-learning";
import { reviewedChat, skillSuggestionMessages, skillSuggestionSaved } from "./skill-suggestion";

const logger = createMarionLogger("memory-review");

const MEMORY_REVIEW_INTERVAL = 20;
const MEMORY_REVIEW_IDLE_MS = 15 * 60_000;
const MEMORY_REVIEW_IDLE_TURNS = 3;
export const MEMORY_REVIEW_MESSAGES = 200;

class MemoryReviewFailed extends Schema.TaggedError<MemoryReviewFailed>()("MemoryReviewFailed", {
  cause: Schema.Defect(),
}) {}

export interface MemoryReviewOptions {
  memories: AgentMemories;
  profileClients: ProfileClients;
  listAgents(): AgentSummary[];
  models(agent: AgentSummary): Effect.Effect<readonly AgentModelOption[], ProviderOperationFailed>;
  createProfileClient(agent: AgentSummary): AgentClient;
  usageObserver(agent: AgentSummary, model: AgentModelOption): GenerationObserver;
  chat(agentId: string, threadId: string | null): readonly ConversationMessage[];
  turnActive(agentId: string, threadId: string | null): boolean;
  appendSystemMessage(agentId: string, threadId: string | null, message: ConversationMessage): void;
  skills?(agentId: string): Effect.Effect<readonly ReviewSkill[], unknown>;
  skillsFull?(agentId: string): Effect.Effect<boolean, unknown>;
  skillLearning?(): SkillLearningMode;
  skillLearner?: SkillLearner;
  redact(text: string): string;
  stopping(): boolean;
  idleMs?: number;
  interval?(): number;
  cursors?: MemoryReviewCursors;
  browsing?: Pick<UserBrowsingLog, "pending" | "reviewed" | "forgetAgent">;
  learning?: LearningService | undefined;
  quotaHeld?(agent: AgentSummary): boolean;
  now?: () => number;
}

export type LearnNowResult = "started" | "busy" | "off" | "limit" | "nothing";

interface ReviewedConversation {
  readonly key: string;
  readonly agentId: string;
  readonly threadId: string | null;
  turns: number;
  cursor: string | null;
  heldLines: ConversationMessage[];
  idle: Fiber.Fiber<void> | null;
  waiting: boolean;
  lastTurnAt: number;
  trigger: ReviewTrigger | null;
  queuedTrigger: ReviewTrigger | null;
}

const TRIGGER_RANK: Record<ReviewTrigger, number> = {
  idle: 0,
  every_turn: 1,
  verified_outcome: 2,
  repeated_failure: 3,
  correction: 4,
  manual: 5,
};

function strongerTrigger(current: ReviewTrigger | null, next: ReviewTrigger): ReviewTrigger {
  return current !== null && TRIGGER_RANK[current] >= TRIGGER_RANK[next] ? current : next;
}

const INDEXED_AUTHORS: ReadonlySet<ConversationMessage["author"]> = new Set(["user", "assistant", "agent"]);

export type ConversationTurnResult = "completed" | "failed" | "ignored";

export class MemoryReview {
  readonly #options: MemoryReviewOptions;
  readonly #conversations = new Map<string, ReviewedConversation>();
  #running: { key: string; agentId: string; fiber: Fiber.Fiber<void> } | null = null;
  readonly #saving = new Map<string, Deferred.Deferred<boolean>>();
  readonly #saved = new Set<string>();
  #scope = Scope.makeUnsafe();

  constructor(options: MemoryReviewOptions) {
    this.#options = options;
  }

  readonly turnEnded = Effect.fn("MemoryReview.turnEnded")(function* (
    this: MemoryReview,
    agentId: string,
    threadId: string | null,
    result: ConversationTurnResult,
    memoryCommitted: boolean,
  ) {
    const counts = result === "completed";
    const conversation = yield* this.#conversation(agentId, threadId);
    yield* this.#stopIdle(conversation);
    this.#flush(conversation);
    conversation.lastTurnAt = this.#now();
    if (result !== "ignored") yield* this.#observeTurn(agentId, threadId, result === "failed");
    if (this.#learningOn(agentId)) {
      if (counts) {
        conversation.turns += 1;
        conversation.trigger = this.#learningTrigger(agentId, threadId) ?? conversation.trigger;
      }
      const everyTurn = counts && this.#options.learning?.learnEveryTurn() === true;
      const immediateTrigger =
        conversation.trigger && conversation.trigger !== "idle"
          ? conversation.trigger
          : everyTurn
            ? "every_turn"
            : null;
      if (immediateTrigger) yield* this.#start(conversation, immediateTrigger);
      yield* this.#startWaiting();
      yield* this.#startIdle(conversation);
      return;
    }
    if (counts && memoryCommitted) {
      conversation.turns = 0;
      if (this.#learnsSkills()) return;
      const messages = yield* Effect.try(() => this.#options.chat(agentId, threadId)).pipe(
        Effect.orElseSucceed(() => []),
      );
      this.#moveCursor(conversation, messages);
      yield* this.#saveCursor(conversation).pipe(Effect.forkIn(this.#scope));
      return;
    }
    if (counts) conversation.turns += 1;
    if (conversation.turns >= this.#interval()) yield* this.#start(conversation);
    yield* this.#startWaiting();
    yield* this.#startIdle(conversation);
  }).bind(this);

  readonly learnNow = Effect.fn("MemoryReview.learnNow")(function* (
    this: MemoryReview,
    agentId: string,
  ): Effect.fn.Return<LearnNowResult> {
    const learning = this.#options.learning;
    if (!learning?.enabled(agentId) || this.#options.stopping()) return "off";
    const conversation = yield* this.#conversation(agentId, null);
    const busy = this.#options.turnActive(agentId, null);
    const decision = learning.gate({
      trigger: "manual",
      agentId,
      lastMessageAt: conversation.lastTurnAt,
      ownerMessagesSinceReview: conversation.turns,
      busy,
    });
    if (!decision.run) return decision.reason === "daily_limit" ? "limit" : decision.reason === "busy" ? "busy" : "off";
    if (this.#running || !this.#options.profileClients.hasSpare()) return "busy";
    const messages = yield* Effect.try(() => this.#options.chat(agentId, null)).pipe(Effect.orElseSucceed(() => []));
    if (!messages.some((message) => message.author === "user")) return "nothing";
    yield* this.#stopIdle(conversation);
    conversation.cursor = null;
    yield* this.#start(conversation, "manual");
    return "started";
  }).bind(this);

  readonly chatCleared = Effect.fn("MemoryReview.chatCleared")(function* (this: MemoryReview, agentId: string) {
    const conversation = yield* this.#conversation(agentId, null);
    yield* this.#stopIdle(conversation);
    this.#flush(conversation);
    yield* this.#start(conversation);
  }).bind(this);

  readonly threadClosed = Effect.fn("MemoryReview.threadClosed")(function* (
    this: MemoryReview,
    agentId: string,
    threadId: string,
  ) {
    const conversation = this.#conversations.get(conversationKey(agentId, threadId));
    if (!conversation) return;
    yield* this.#stopIdle(conversation);
    this.#flush(conversation);
    if (conversation.turns > 0) yield* this.#start(conversation);
  }).bind(this);

  readonly forgetThread = Effect.fn("MemoryReview.forgetThread")(function* (
    this: MemoryReview,
    agentId: string,
    threadId: string,
  ) {
    const key = conversationKey(agentId, threadId);
    const conversation = this.#conversations.get(key);
    this.#conversations.delete(key);
    if (conversation) yield* this.#stopIdle(conversation);
    const running = this.#running;
    if (running?.key === key) yield* Fiber.interrupt(running.fiber);
    yield* this.#options.cursors?.set(agentId, threadId, null) ?? Effect.void;
  }).bind(this);

  readonly cancel = Effect.fn("MemoryReview.cancel")(function* (this: MemoryReview, agentId: string) {
    for (const conversation of [...this.#conversations.values()]) {
      if (conversation.agentId !== agentId) continue;
      this.#conversations.delete(conversation.key);
      yield* this.#stopIdle(conversation);
    }
    const running = this.#running;
    if (running?.agentId === agentId) yield* Fiber.interrupt(running.fiber);
    yield* this.#options.cursors?.forgetAgent(agentId) ?? Effect.void;
    yield* this.#options.browsing?.forgetAgent(agentId) ?? Effect.void;
    const learning = this.#options.learning;
    if (learning)
      yield* Effect.try(() => learning.forgetAgent(agentId)).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => logger.warn("Could not delete the agent's Learning records.", { error: cause })),
        ),
      );
  }).bind(this);

  readonly saveSuggestion = Effect.fn("MemoryReview.saveSuggestion")(function* (
    this: MemoryReview,
    agentId: string,
    threadId: string | null,
    messageId: string,
  ) {
    const key = `${conversationKey(agentId, threadId)}:${messageId}`;
    const running = this.#saving.get(key);
    if (running) return yield* Deferred.await(running);
    if (this.#saved.has(key)) return true;
    const ended = Deferred.makeUnsafe<boolean>();
    this.#saving.set(key, ended);
    return yield* this.#saveSuggestion(agentId, threadId, messageId, () => this.#saved.add(key)).pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          this.#saving.delete(key);
          Deferred.doneUnsafe(ended, Effect.succeed(Exit.isSuccess(exit) && exit.value));
        }),
      ),
    );
  }).bind(this);

  readonly #saveSuggestion = Effect.fn("MemoryReview.saveSuggestionOnce")(function* (
    this: MemoryReview,
    agentId: string,
    threadId: string | null,
    messageId: string,
    saved: () => void,
  ) {
    const options = this.#options;
    const messages = yield* Effect.try(() => options.chat(agentId, threadId)).pipe(Effect.orElseSucceed(() => []));
    const index = messages.findIndex((message) => message.id === messageId);
    const message = messages[index];
    const target = message ? skillSuggestionTarget(message) : null;
    const name = message?.skillSuggestion?.name;
    if (!message || !target || !name) return false;
    if (skillSuggestionSaved(messages, index)) return true;
    const agent = options.listAgents().find((candidate) => candidate.id === agentId);
    if (!agent || options.stopping()) return false;
    const model = backgroundModel(agent, yield* options.models(agent).pipe(Effect.orElseSucceed(() => [])));
    if (!model) return false;
    const suggestion: SkillReviewSuggestion = {
      ...target,
      name,
      message: message.text,
    };
    const turnId = `${REVIEW_TURN_PREFIX}${randomUUID()}`;
    const line = yield* this.#learn(agent, model, suggestion, reviewedChat(messages, index), turnId, true);
    if (!line) return false;
    saved();
    const conversation = yield* this.#conversation(agentId, threadId);
    if (options.turnActive(agentId, threadId)) conversation.heldLines.push(line);
    else
      yield* Effect.try(() => options.appendSystemMessage(agentId, threadId, line)).pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => logger.warn("Could not show the saved skill in the chat.", { error: cause })),
        ),
      );
    return true;
  }).bind(this);

  readonly dispose = Effect.fn("MemoryReview.dispose")(function* (this: MemoryReview) {
    yield* Scope.close(this.#scope, Exit.void);
    this.#scope = Scope.makeUnsafe();
    this.#running = null;
    this.#conversations.clear();
  }).bind(this);

  #interval(): number {
    return this.#options.interval?.() ?? MEMORY_REVIEW_INTERVAL;
  }

  running(): boolean {
    return !this.#off();
  }

  #learnsSkills(): boolean {
    return this.#options.skills !== undefined && (this.#options.skillLearning?.() ?? "ask") !== "off";
  }

  #off(): boolean {
    return this.#interval() <= 0;
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  #learningOn(agentId: string): boolean {
    return this.#options.learning?.enabled(agentId) === true;
  }

  #learningTrigger(agentId: string, threadId: string | null): ReviewTrigger | null {
    const learning = this.#options.learning;
    if (!learning) return null;
    let messages: readonly ConversationMessage[];
    try {
      messages = this.#options.chat(agentId, threadId);
    } catch {
      return null;
    }
    const ownerIndex = messages.findLastIndex((message) => message.author === "user");
    const owner = messages[ownerIndex];
    if (!owner) return null;
    const failures = messages
      .slice(ownerIndex + 1)
      .flatMap((message) => message.trace?.steps ?? [])
      .filter((step) => step.failed === true)
      .map(failureFingerprint);
    if (failures.length > 0 && learning.recordFailures(agentId, failures)) return "repeated_failure";
    if (isOwnerCorrection(owner.text)) return "correction";
    if (!isOwnerAcceptance(owner.text)) return null;
    const earlierSteps = messages
      .slice(0, ownerIndex)
      .slice(-6)
      .flatMap((message) => message.trace?.steps ?? []);
    return earlierSteps.length > 0 && earlierSteps.every((step) => step.failed !== true) ? "verified_outcome" : null;
  }

  readonly #conversation = Effect.fn("MemoryReview.conversation")(function* (
    this: MemoryReview,
    agentId: string,
    threadId: string | null,
  ) {
    const key = conversationKey(agentId, threadId);
    const known = this.#conversations.get(key);
    if (known) return known;
    const cursors = this.#options.cursors;
    if (cursors) yield* cursors.load();
    const added = this.#conversations.get(key);
    if (added) return added;
    const conversation: ReviewedConversation = {
      key,
      agentId,
      threadId,
      turns: 0,
      cursor: cursors?.get(agentId, threadId) ?? null,
      heldLines: [],
      idle: null,
      waiting: false,
      lastTurnAt: this.#now(),
      trigger: null,
      queuedTrigger: null,
    };
    this.#conversations.set(key, conversation);
    return conversation;
  }).bind(this);

  #saveCursor(conversation: ReviewedConversation): Effect.Effect<void> {
    if (this.#conversations.get(conversation.key) !== conversation) return Effect.void;
    return this.#options.cursors?.set(conversation.agentId, conversation.threadId, conversation.cursor) ?? Effect.void;
  }

  readonly #stopIdle = Effect.fn("MemoryReview.stopIdle")(function* (
    this: MemoryReview,
    conversation: ReviewedConversation,
  ) {
    const idle = conversation.idle;
    conversation.idle = null;
    if (idle) yield* Fiber.interrupt(idle);
  }).bind(this);

  readonly #startIdle = Effect.fn("MemoryReview.startIdle")(function* (
    this: MemoryReview,
    conversation: ReviewedConversation,
  ) {
    if (conversation.turns < MEMORY_REVIEW_IDLE_TURNS || this.#off() || this.#options.stopping()) return;
    const learning = this.#learningOn(conversation.agentId);
    const idleMs = this.#options.idleMs ?? (learning ? LEARNING_LIMITS.idleBeforeReviewMs : MEMORY_REVIEW_IDLE_MS);
    conversation.idle = yield* Effect.sleep(idleMs).pipe(
      Effect.andThen(
        Effect.suspend(() => {
          conversation.idle = null;
          if (this.#conversations.get(conversation.key) !== conversation) return Effect.void;
          if (conversation.turns < MEMORY_REVIEW_IDLE_TURNS) return Effect.void;
          if (this.#options.turnActive(conversation.agentId, conversation.threadId)) return Effect.void;
          return this.#start(conversation).pipe(Effect.andThen(this.#consolidateWhenDue()));
        }),
      ),
      Effect.forkIn(this.#scope),
    );
  }).bind(this);

  #consolidateWhenDue(): Effect.Effect<void> {
    const learning = this.#options.learning;
    if (!learning?.consolidationDue() || this.#options.stopping()) return Effect.void;
    return learning.consolidate().pipe(
      Effect.asVoid,
      Effect.catchCause((cause) =>
        Effect.sync(() => logger.warn("Could not run the weekly learning consolidation.", { error: cause })),
      ),
    );
  }

  readonly #start = Effect.fn("MemoryReview.start")(function* (
    this: MemoryReview,
    conversation: ReviewedConversation,
    trigger: ReviewTrigger = "idle",
  ): Effect.fn.Return<void> {
    if ((this.#off() && trigger !== "manual") || this.#options.stopping()) return;
    const learning = this.#learningOn(conversation.agentId) ? this.#options.learning : undefined;
    if (learning && trigger !== "manual") {
      const decision = learning.gate({
        trigger,
        agentId: conversation.agentId,
        lastMessageAt: conversation.lastTurnAt,
        ownerMessagesSinceReview: conversation.turns,
        busy: this.#options.turnActive(conversation.agentId, conversation.threadId),
      });
      if (!decision.run) {
        if (decision.reason === "off" || decision.reason === "agent_off") {
          conversation.waiting = false;
          conversation.queuedTrigger = null;
        }
        return;
      }
    }
    if (this.#running || !this.#options.profileClients.hasSpare() || this.#quotaHeld(conversation, trigger)) {
      conversation.waiting = true;
      conversation.queuedTrigger = strongerTrigger(conversation.queuedTrigger, trigger);
      return;
    }
    conversation.waiting = false;
    conversation.queuedTrigger = null;
    const signal = learningSignal(trigger === "idle" ? (conversation.trigger ?? trigger) : trigger);
    if (learning) {
      learning.reviewStarted(conversation.agentId);
      conversation.trigger = null;
    }
    const turnsBefore = conversation.turns;
    const fiber = yield* this.#review(conversation, learning ? signal : null, trigger).pipe(
      Effect.tap(() => learning?.settlePending() ?? Effect.void),
      Effect.catch((failure) =>
        Effect.sync(() => {
          conversation.turns += turnsBefore;
          if (learning) learning.reviewFailed(conversation.agentId);
          if (failure.cause instanceof GenerationUsageLimitError) return;
          logger.warn("Could not review the agent's memories. The next review reads the same messages again.", {
            error: failure.cause,
          });
        }),
      ),
      Effect.ensuring(
        Effect.suspend(() => {
          if (this.#running?.key === conversation.key) this.#running = null;
          return this.#startWaiting();
        }),
      ),
      Effect.forkIn(this.#scope),
    );
    this.#running = { key: conversation.key, agentId: conversation.agentId, fiber };
  }).bind(this);

  readonly retryWaiting = Effect.fn("MemoryReview.retryWaiting")(function* (this: MemoryReview) {
    if (this.#options.stopping()) return;
    yield* this.#startWaiting();
  }).bind(this);

  #quotaHeld(conversation: ReviewedConversation, trigger: ReviewTrigger): boolean {
    const held = this.#options.quotaHeld;
    if (!held || trigger === "manual") return false;
    const agent = this.#options.listAgents().find((candidate) => candidate.id === conversation.agentId);
    return agent !== undefined && held(agent);
  }

  readonly #startWaiting = Effect.fn("MemoryReview.startWaiting")(function* (
    this: MemoryReview,
  ): Effect.fn.Return<void> {
    if (this.#running) return;
    for (const conversation of [...this.#conversations.values()]) {
      if (!conversation.waiting) continue;
      yield* this.#start(conversation, conversation.queuedTrigger ?? "idle");
      if (this.#running) return;
    }
  }).bind(this);

  readonly #review = Effect.fn("MemoryReview.review")(
    function* (
      this: MemoryReview,
      conversation: ReviewedConversation,
      signal: ProposalDraft["signal"] | null,
      trigger: ReviewTrigger,
    ) {
      const options = this.#options;
      const { agentId, threadId } = conversation;
      const messages = yield* Effect.try(() => options.chat(agentId, threadId));
      const turnsBefore = conversation.turns;
      conversation.turns = 0;
      const excerpt = reviewExcerpt(messages, conversation.cursor);
      const reviewedTo = messages.at(-1)?.id ?? conversation.cursor;
      const advance = () => this.#advance(conversation, reviewedTo);
      if (!excerpt.some((message) => message.author === "user")) return yield* advance();
      const agent = options.listAgents().find((candidate) => candidate.id === agentId);
      if (!agent || options.stopping()) return;
      const memoryEnabled = agentMemoryEnabled(agent);
      if (!memoryEnabled && !this.#skillLearningOn()) return yield* advance();
      const model = backgroundModel(agent, yield* options.models(agent));
      if (options.stopping()) return;
      if (!model) return yield* advance();
      if (!options.profileClients.hasSpare()) {
        conversation.turns += turnsBefore;
        conversation.waiting = true;
        conversation.queuedTrigger = strongerTrigger(conversation.queuedTrigger, trigger);
        return;
      }
      const base = yield* Effect.try(() => options.memories.reviewBase(agentId));
      const redacted = base.memories.map((entry) => ({
        ...entry,
        memory: { ...entry.memory, text: options.redact(entry.memory.text) },
      }));
      const hidden = new Set(
        redacted
          .filter((entry, index) => entry.memory.text !== base.memories[index]?.memory.text)
          .map((entry) => entry.memory.id),
      );
      const skillInput = yield* this.#skillInput(agentId, messages);
      if (!memoryEnabled && !skillInput) return yield* advance();
      const browsing = options.browsing && memoryEnabled ? yield* options.browsing.pending(agentId) : [];
      const shownExcerpt = excerpt.map((message) => {
        const shown = redactedMessage(message, options.redact);
        return { ...shown, text: truncateMiddle(shown.text, INPUT_LIMITS.sideQuestionEarlierText) };
      });
      const reviewed =
        signal === null ? shownExcerpt : trimToBudget(shownExcerpt, LEARNING_LIMITS.reviewInputCharacters);
      const prompt = [
        memoryReviewPrompt(
          agent,
          { ...base, memories: memoryEnabled ? redacted : [] },
          reviewed,
          skillInput ?? undefined,
          browsing.map((step) => redactedStep(step, options.redact)),
        ),
        ...(signal === null ? [] : [learningReviewRules(LEARNING_LIMITS.proposalsPerReview)]),
      ].join("\n\n");
      const client = yield* Effect.try(() => options.createProfileClient(agent));
      const answer = yield* options.profileClients.run(client, (cancelled) =>
        generateTextWithoutTools(
          client,
          withBackgroundEffort(model),
          prompt,
          cancelled,
          options.usageObserver(agent, model),
        ),
      );
      const json = yield* Effect.try(() => extractJsonObject(answer));
      const result = yield* Schema.decodeUnknownEffect(MemoryReviewResult)(json);
      const lastStep = browsing.at(-1);
      if (lastStep) yield* options.browsing?.reviewed(agentId, lastStep.at) ?? Effect.void;
      const operations = memoryEnabled
        ? result.operations.filter((operation) => operation.type === "add" || !hidden.has(operation.memoryId))
        : [];
      const suggestion = skillInput
        ? yield* Schema.decodeUnknownEffect(SkillReviewResult)(json).pipe(
            Effect.map(({ skill }) => acceptedSuggestion(skill, skillInput.skills, skillInput.canCreate)),
            Effect.map((accepted) =>
              accepted?.action === "update" &&
              excerpt.some(
                (message) =>
                  !isReviewTurn(message.turnId) && skillConversationEvent(message)?.skillId === accepted.skillId,
              )
                ? null
                : accepted,
            ),
            Effect.orElseSucceed(() => null),
          )
        : null;
      if (options.stopping()) return;
      if (operations.length === 0 && !suggestion) return yield* advance();
      if (!options.listAgents().some((candidate) => candidate.id === agentId)) return;
      if (signal !== null && options.learning) {
        const asked = suggestion !== null && skillInput?.automatic === false;
        const drafts = learningDrafts(agentId, operations, asked ? null : suggestion, signal);
        const evidence = reviewed
          .filter((message) => message.author === "user")
          .slice(-6)
          .map((message) => ({ agentId, threadId, messageId: message.id }));
        yield* options.learning.submit(drafts, evidence, { limit: LEARNING_LIMITS.proposalsPerReview });
        if (asked) {
          conversation.heldLines.push(
            skillSuggestionMessage(`${REVIEW_TURN_PREFIX}${randomUUID()}`, suggestion, options.redact),
          );
          this.#flush(conversation);
        }
        return yield* advance();
      }
      const turnId = `${REVIEW_TURN_PREFIX}${randomUUID()}`;
      const changes =
        operations.length === 0
          ? []
          : yield* Effect.try(() => options.memories.applyReview(agentId, base, operations, turnId));
      yield* advance();
      const learned =
        suggestion && skillInput?.automatic
          ? yield* this.#learn(agent, model, suggestion, excerpt, turnId, false)
          : null;
      const lines = [
        memoryChangesMessage(turnId, changes, options.redact),
        skillInput?.automatic ? learned : suggestion && skillSuggestionMessage(turnId, suggestion, options.redact),
      ].filter((line): line is ConversationMessage => line !== null);
      if (options.turnActive(agentId, threadId)) conversation.heldLines.push(...lines);
      else for (const line of lines) yield* Effect.try(() => options.appendSystemMessage(agentId, threadId, line));
    },
    Effect.mapError((failure) => new MemoryReviewFailed({ cause: failure })),
  ).bind(this);

  #skillLearningOn(): boolean {
    return this.#options.skills !== undefined && (this.#options.skillLearning?.() ?? "ask") !== "off";
  }

  #skillInput(agentId: string, messages: readonly ConversationMessage[]): Effect.Effect<SkillReviewInput | null> {
    const { skills, skillsFull, redact, skillLearner } = this.#options;
    const mode = this.#options.skillLearning?.() ?? "ask";
    if (!skills || !this.#skillLearningOn()) return Effect.succeed(null);
    const full = skillsFull
      ? Effect.suspend(() => skillsFull(agentId)).pipe(Effect.orElseSucceed(() => false))
      : Effect.succeed(false);
    return Effect.all([Effect.suspend(() => skills(agentId)), full]).pipe(
      Effect.map(
        ([list, atLimit]): SkillReviewInput => ({
          skills: list.map((skill) => ({
            skillId: skill.skillId,
            name: redact(skill.name),
            description: skill.description === undefined ? undefined : redact(skill.description),
          })),
          earlierSuggestions: earlierSkillLines(messages).map(redact),
          automatic: mode === "automatic" && skillLearner !== undefined,
          canCreate: !atLimit,
        }),
      ),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          logger.warn("Could not list the agent's skills for its memory review.", { error: cause });
          return null;
        }),
      ),
    );
  }

  #writeSkill(
    agent: AgentSummary,
    model: AgentModelOption,
    suggestion: SkillReviewSuggestion,
    excerpt: readonly ConversationMessage[],
    userAsked: boolean,
    guarded = false,
  ) {
    const options = this.#options;
    return Effect.gen(function* () {
      const learner = options.skillLearner;
      if (!learner) return null;
      const skillId = suggestion.action === "update" ? suggestion.skillId : undefined;
      const current = skillId ? yield* learner.read(skillId) : undefined;
      const shown = current && {
        ...current,
        description: options.redact(current.description),
        instructions: options.redact(current.instructions),
      };
      if (shown && (shown.description !== current.description || shown.instructions !== current.instructions))
        return yield* Effect.fail(new Error("The skill holds redacted text, so the review does not rewrite it."));
      if (current && !writerCanRevise(current))
        return yield* Effect.fail(
          new Error("The skill is too long to write again, so the review does not rewrite it."),
        );
      const free = userAsked ? !options.profileClients.busy() : options.profileClients.hasSpare();
      if (!free || options.stopping()) return null;
      const prompt = skillWriterPrompt(
        agent,
        suggestion,
        excerpt.map((message) => redactedMessage(message, options.redact)),
        shown,
      );
      const client = yield* Effect.try(() => options.createProfileClient(agent));
      const answer = yield* options.profileClients.run(client, (cancelled) =>
        generateTextWithoutTools(
          client,
          withBackgroundEffort(model),
          prompt,
          cancelled,
          options.usageObserver(agent, model),
        ),
      );
      const written = yield* Schema.decodeUnknownEffect(SkillWriterResult)(
        yield* Effect.try(() => extractJsonObject(answer)),
      );
      if (current && !revisionKeepsSkill(current, written.instructions))
        return yield* Effect.fail(
          new Error("The revision drops text or letters of the skill, so the review does not save it."),
        );
      if (options.stopping()) return null;
      const draft: LearnedSkillDraft =
        skillId && current
          ? {
              action: "update",
              skillId,
              expectedRevision: current.revision,
              description: options.redact(written.description),
              instructions: options.redact(written.instructions),
            }
          : {
              action: "create",
              name: options.redact(suggestion.name),
              description: options.redact(written.description),
              instructions: options.redact(written.instructions),
            };
      if (guarded && isLockedRule(`${draft.description}\n${draft.instructions}`))
        return yield* new LearningSkillRefused({ reason: "locked" });
      const event = yield* learner.save(agent.id, draft);
      const before: LearnedSkillSnapshot | null =
        skillId && current
          ? {
              skillId,
              revision: current.revision,
              description: current.description,
              instructions: current.instructions,
            }
          : null;
      const after: LearnedSkillSnapshot = {
        skillId: event.skillId,
        revision: event.revision,
        description: draft.description,
        instructions: draft.instructions,
      };
      return { event, before, after };
    });
  }

  readonly writeLearnedSkill = Effect.fn("MemoryReview.writeLearnedSkill")(function* (
    this: MemoryReview,
    agentId: string,
    request: {
      readonly skillId: string | null;
      readonly name: string;
      readonly lesson: string;
      readonly evidence: readonly { readonly threadId: string | null; readonly messageId: string }[];
    },
  ) {
    const options = this.#options;
    const agent = options.listAgents().find((candidate) => candidate.id === agentId);
    if (!agent || options.stopping()) return yield* Effect.fail(new Error("The agent is gone."));
    const model = backgroundModel(agent, yield* options.models(agent));
    if (!model) return yield* Effect.fail(new Error("The agent has no model for the skill writer."));
    const threadId = request.evidence[0]?.threadId ?? null;
    const messages = yield* Effect.try(() => options.chat(agentId, threadId)).pipe(Effect.orElseSucceed(() => []));
    const evidenceIds = new Set(request.evidence.map((ref) => ref.messageId));
    const last = messages.findLastIndex((message) => evidenceIds.has(message.id));
    const excerpt =
      last >= 0 ? messages.slice(Math.max(0, last - 39), Math.min(messages.length, last + 6)) : messages.slice(-40);
    const suggestion: SkillReviewSuggestion = request.skillId
      ? { action: "update", skillId: request.skillId, name: request.name, message: request.lesson }
      : { action: "create", name: request.name, message: request.lesson };
    const written = yield* this.#writeSkill(agent, model, suggestion, excerpt, true, true).pipe(
      Effect.mapError((cause) =>
        cause instanceof GenerationUsageLimitError ? new LearningSkillRefused({ reason: "busy" }) : cause,
      ),
    );
    if (!written) return yield* new LearningSkillRefused({ reason: "busy" });
    return { before: written.before, after: written.after };
  }).bind(this);

  #learn(
    agent: AgentSummary,
    model: AgentModelOption,
    suggestion: SkillReviewSuggestion,
    excerpt: readonly ConversationMessage[],
    turnId: string,
    userAsked: boolean,
  ): Effect.Effect<ConversationMessage | null> {
    const options = this.#options;
    return this.#writeSkill(agent, model, suggestion, excerpt, userAsked).pipe(
      Effect.map((written): ConversationMessage | null => {
        if (!written) return null;
        const { event } = written;
        return {
          id: `${turnId}:skill-${event.action}`,
          turnId,
          author: "system",
          source: "system",
          status: "completed",
          createdAt: new Date().toISOString(),
          itemType: skillConversationEventItemType(event),
          text: options.redact(event.skillName),
        };
      }),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          logger.warn("Could not save the skill that the memory review found.", {
            error: cause,
          });
          return null;
        }),
      ),
    );
  }

  #advance(conversation: ReviewedConversation, cursor: string | null): Effect.Effect<void> {
    conversation.cursor = cursor;
    return this.#saveCursor(conversation);
  }

  readonly #observeTurn = Effect.fn("MemoryReview.observeTurn")(function* (
    this: MemoryReview,
    agentId: string,
    threadId: string | null,
    failed: boolean,
  ) {
    const learning = this.#options.learning;
    if (!learning) return;
    const messages = yield* Effect.try((): readonly ConversationMessage[] =>
      this.#options.chat(agentId, threadId),
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.sync((): readonly ConversationMessage[] => {
          logger.warn("Could not read the chat to record the turn for Learning.", { error: cause });
          return [];
        }),
      ),
    );
    if (messages.length === 0) return;
    yield* Effect.try(() =>
      learning.indexChat(
        messages
          .filter(
            (message) =>
              INDEXED_AUTHORS.has(message.author) && message.status !== "streaming" && !isReviewTurn(message.turnId),
          )
          .map((message) => ({
            agentId,
            threadId,
            messageId: message.id,
            author: message.author,
            createdAt: message.createdAt,
            text: message.text,
          })),
      ),
    ).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => logger.warn("Could not add the chat to the session search index.", { error: cause })),
      ),
    );
    if (!learning.enabled(agentId)) return;
    const reverted = yield* learning.recordTurnOutcome(agentId, failed || turnFailed(messages)).pipe(
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          logger.warn("Could not record the turn result for Learning.", { error: cause });
          return [];
        }),
      ),
    );
    if (reverted.length === 0) return;
    const conversation = yield* this.#conversation(agentId, threadId);
    conversation.heldLines.push(
      ...reverted.map((regression) => learningRegressionMessage(regression, this.#options.redact)),
    );
    this.#flush(conversation);
  }).bind(this);

  #moveCursor(conversation: ReviewedConversation, messages: readonly ConversationMessage[]): void {
    const last = messages.at(-1);
    if (last) conversation.cursor = last.id;
  }

  #flush(conversation: ReviewedConversation): void {
    const lines = conversation.heldLines;
    if (lines.length === 0 || this.#options.turnActive(conversation.agentId, conversation.threadId)) return;
    conversation.heldLines = [];
    for (const line of lines) {
      try {
        this.#options.appendSystemMessage(conversation.agentId, conversation.threadId, line);
      } catch (error) {
        logger.warn("Could not show the memory review's changes.", { error });
      }
    }
  }
}

function learningSignal(trigger: ReviewTrigger): ProposalDraft["signal"] {
  if (trigger === "correction" || trigger === "verified_outcome" || trigger === "repeated_failure") return trigger;
  if (trigger === "every_turn") return "verified_outcome";
  return "consolidation";
}

function learningDrafts(
  agentId: string,
  operations: readonly MemoryReviewOperation[],
  suggestion: SkillReviewSuggestion | null,
  signal: ProposalDraft["signal"],
): ProposalDraft[] {
  const scope = learningAgentScope(agentId);
  const memoryDrafts = operations.map((operation): ProposalDraft => {
    const reason = operation.reason ?? "";
    const durability = ("durability" in operation ? operation.durability : undefined) ?? "durable";
    if (operation.type === "forget")
      return {
        scope,
        target: "memory",
        operation: "retire",
        targetId: operation.memoryId,
        relatedIds: [],
        text: "",
        reason,
        signal,
        durability,
      };
    if (operation.type === "update")
      return {
        scope,
        target: isLessonText(operation.text) ? "lesson" : "memory",
        operation: "update",
        targetId: operation.memoryId,
        relatedIds: [],
        text: operation.text,
        reason,
        signal,
        durability,
        ...draftSite(operation.site),
      };
    return {
      scope,
      target: operation.kind === "lesson" ? "lesson" : "memory",
      operation: "add",
      targetId: null,
      relatedIds: [],
      text: operation.kind === "lesson" ? lessonText(operation.text) : operation.text,
      reason,
      signal,
      durability,
      inclusion: operation.inclusion,
      ...draftSite(operation.site),
    };
  });
  if (!suggestion) return memoryDrafts;
  const skillDraft: ProposalDraft = {
    scope,
    target: "skill",
    operation: suggestion.action === "update" ? "update" : "add",
    targetId: suggestion.action === "update" ? (suggestion.skillId ?? null) : null,
    relatedIds: [],
    text: skillProposalText(suggestion.name, suggestion.message),
    reason: "",
    signal,
    durability: "durable",
  };
  return [skillDraft, ...memoryDrafts];
}

function redactedStep(step: UserBrowsingStep, redact: (text: string) => string): UserBrowsingStep {
  return {
    ...step,
    path: redact(step.path),
    ...(step.title === undefined ? {} : { title: redact(step.title) }),
    ...(step.name === undefined ? {} : { name: redact(step.name) }),
  };
}

function redactedMessage(message: ConversationMessage, redact: (text: string) => string): ConversationMessage {
  const trace = message.trace;
  return {
    ...message,
    text: redact(message.text),
    ...(trace
      ? {
          trace: {
            ...trace,
            steps: trace.steps.map((step) => ({
              ...step,
              ...(step.text === undefined ? {} : { text: redact(step.text) }),
              ...(step.command === undefined ? {} : { command: redact(step.command) }),
              ...(step.error === undefined ? {} : { error: redact(step.error) }),
            })),
          },
        }
      : {}),
  };
}

function earlierSkillLines(messages: readonly ConversationMessage[]): string[] {
  const suggestions = new Set(skillSuggestionMessages(messages));
  return messages.flatMap((message) => {
    if (suggestions.has(message)) return [message.text];
    const event = skillConversationEvent(message);
    return event && event.action !== "installed" ? [`Saved a change to the skill "${event.skillName}".`] : [];
  });
}

function skillSuggestionMessage(
  turnId: string,
  suggestion: SkillReviewSuggestion,
  redact: (text: string) => string,
): ConversationMessage {
  return {
    id: `${turnId}:skill-suggestion`,
    turnId,
    author: "system",
    source: "system",
    status: "completed",
    createdAt: new Date().toISOString(),
    itemType: skillSuggestionItemType(
      suggestion.action === "update" && suggestion.skillId
        ? { action: "update", skillId: suggestion.skillId }
        : { action: "create" },
    ),
    text: redact(suggestion.message),
    skillSuggestion: { name: redact(suggestion.name).slice(0, SKILL_SUGGESTION_NAME_CHARACTERS) },
  };
}

const REVIEW_TURN_PREFIX = "memory-review-";

function isReviewTurn(turnId: string | undefined): boolean {
  return turnId?.startsWith(REVIEW_TURN_PREFIX) === true;
}

function draftSite(site: string | null | undefined): { site?: string } {
  const normalized = site ? normalizeMemorySite(site) : null;
  return normalized ? { site: normalized } : {};
}

function turnFailed(messages: readonly ConversationMessage[]): boolean {
  const ownerIndex = messages.findLastIndex((message) => message.author === "user");
  const owner = messages[ownerIndex];
  if (owner && isOwnerCorrection(owner.text)) return true;
  const replies = messages.slice(ownerIndex + 1).filter((message) => !isReviewTurn(message.turnId));
  if (replies.some((message) => message.status === "failed")) return true;
  const lastStep = replies.flatMap((message) => message.trace?.steps ?? []).at(-1);
  return lastStep?.failed === true;
}

function reviewExcerpt(messages: readonly ConversationMessage[], cursor: string | null) {
  let end = messages.length;
  while (end > 0) {
    const message = messages[end - 1];
    if (!message || !isContextResetMarker(message)) break;
    end -= 1;
  }
  let start = 0;
  for (let index = end - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message && (message.id === cursor || isContextResetMarker(message))) {
      start = index + 1;
      break;
    }
  }
  return messages.slice(start, end);
}
