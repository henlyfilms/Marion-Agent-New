import { randomUUID } from "node:crypto";
import {
  type ConversationPlan,
  type ConversationPlanStepStatus,
  type ConversationWorkRunActivity,
  type ConversationWorkRunActivityKind,
  type ConversationWorkRunActivityStatus,
  type ConversationWorkRunTokens,
  clampConversationPlan,
  WORK_RUN_ACTIVITY_DETAIL_LIMIT,
  WORK_RUN_ACTIVITY_LIMIT,
  workRunText,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect } from "effect";
import { tokenIntensity } from "../../backend/agent/coder-usage-meter";
import type { CoderRunUsage } from "../../backend/agent/personal-tools";
import {
  type MarionCodeHostOptions,
  type MarionCodeModelSelection,
  MarionCodeRequestFailed,
  type MarionCodeThreadSubscription,
  type MarionCodeThreads,
} from "./marion-code-client";
import {
  isTerminalRunStatus,
  type MarionCodeMessage,
  type MarionCodeProviderTurn,
  type MarionCodeRun,
  type MarionCodeRuntimeMode,
  type MarionCodeStreamItem,
  type MarionCodeTurnItem,
} from "./marion-code-wire";

const logger = createMarionLogger("builder-thread-runs");

const BUILDER_MESSAGE_PREFIX = "marion-agent:";
const BUILDER_STALL_MINUTES_ENV = "MARION_BUILDER_STALL_MINUTES";
const BUILDER_STALL_TIMEOUT_MS = 20 * 60_000;
const OPEN_TOOL_STALL_FACTOR = 9;
const OPEN_TOOL_ITEMS: ReadonlySet<string> = new Set(["command_execution", "dynamic_tool", "subagent", "web_search"]);

const PROGRESS_INTERVAL_MS = 1_500;
const INTERRUPT_GRACE_MS = 15_000;
const STOP_GRACE_MS = 10_000;
const RUN_START_LIMIT_MS = 120_000;
const CONNECTION_LOST_LIMIT_MS = 5 * 60_000;
const CONTINUATION_LIMIT_MS = 60_000;
const CONTINUATION_RETRY_LIMIT_MS = 200_000;
const MESSAGE_RESEND_LIMIT = 3;
const IDLE_CHECK_LIMIT_MS = 30_000;
const SLEEP_GAP_MS = 5_000;
const SERVER_RECOVERY_ITEM = ":server-recovery";
const NOT_STARTED_RUN_STATUSES: ReadonlySet<string> = new Set(["preparing", "queued"]);

export function builderStallTimeoutMs(environment: Readonly<Record<string, string | undefined>> = process.env): number {
  const minutes = Number(environment[BUILDER_STALL_MINUTES_ENV]);
  return Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60_000) : BUILDER_STALL_TIMEOUT_MS;
}

export interface BuilderClock {
  now(): number;
  every(ms: number, run: () => void): () => void;
  after(ms: number, run: () => void): () => void;
}

const SYSTEM_CLOCK: BuilderClock = {
  now: Date.now,
  every: (ms, run) => {
    const timer = setInterval(run, ms);
    timer.unref();
    return () => clearInterval(timer);
  },
  after: (ms, run) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return () => clearTimeout(timer);
  },
};

class AwakeTime {
  readonly #clock: BuilderClock;
  readonly #tickMs: number;
  #last: number;
  #awakeMs = 0;

  constructor(clock: BuilderClock, tickMs: number) {
    this.#clock = clock;
    this.#tickMs = tickMs;
    this.#last = clock.now();
  }

  read(): number {
    const now = this.#clock.now();
    const passed = Math.max(0, now - this.#last);
    this.#last = now;
    this.#awakeMs += passed > this.#tickMs * 2 + SLEEP_GAP_MS ? this.#tickMs : passed;
    return this.#awakeMs;
  }
}

function isHostBuilderMessage(messageId: string): boolean {
  return messageId.startsWith(BUILDER_MESSAGE_PREFIX);
}

const ACTIVITY_KIND: Readonly<Record<string, ConversationWorkRunActivityKind>> = {
  command_execution: "command",
  file_change: "edit",
  file_search: "search",
  web_search: "web",
  subagent: "agent",
  todo_list: "plan",
  proposed_plan: "plan",
  assistant_message: "note",
  system_notice: "note",
  dynamic_tool: "other",
  approval_request: "other",
  user_input_request: "other",
  error: "other",
  run_interrupt_result: "other",
};

const ACTIVITY_STATUS: Readonly<Record<string, ConversationWorkRunActivityStatus>> = {
  completed: "done",
  failed: "failed",
  cancelled: "stopped",
  interrupted: "stopped",
};

function inputText(input: unknown): string {
  if (typeof input === "string") return input;
  if (input === undefined || input === null) return "";
  if (typeof input === "object" && Object.keys(input).length === 0) return "";
  try {
    return JSON.stringify(input);
  } catch (error) {
    logger.debug("Could not show a tool input.", toLogValue(error));
    return "";
  }
}

function ownerRequestText(item: MarionCodeTurnItem): string {
  const question = item.questions?.map((entry) => entry.question ?? entry.header ?? "").find((text) => text !== "");
  return item.prompt ?? item.reason ?? question ?? item.title ?? item.requestKind ?? "";
}

function activityDetail(item: MarionCodeTurnItem): string {
  switch (item.type) {
    case "command_execution":
      return inputText(item.input) || item.title || "";
    case "file_change":
      return item.fileName ?? item.title ?? "";
    case "file_search":
      return item.pattern ?? item.patterns?.join(", ") ?? item.title ?? "";
    case "assistant_message":
      return item.text ?? "";
    case "system_notice":
    case "run_interrupt_result":
      return item.message ?? item.title ?? "";
    case "approval_request":
    case "user_input_request":
      return `Waits for the owner: ${ownerRequestText(item)}`;
    case "error":
      return item.failure?.message ?? item.title ?? "";
    case "dynamic_tool":
      return [item.title ?? item.toolName ?? "", inputText(item.input)].filter((part) => part !== "").join(": ");
    default:
      return item.title ?? inputText(item.input);
  }
}

const PLAN_STEP_STATUS: Readonly<Record<string, ConversationPlanStepStatus>> = {
  pending: "pending",
  running: "inProgress",
  completed: "completed",
};

export function builderPlan(items: readonly MarionCodeTurnItem[]): ConversationPlan | null {
  const item = items.findLast((entry) => entry.type === "todo_list" && (entry.steps?.length ?? 0) > 0);
  if (!item?.steps) return null;
  return clampConversationPlan({
    explanation: item.explanation?.trim() || null,
    steps: item.steps.map((step) => ({
      id: step.id,
      text: step.text,
      status: PLAN_STEP_STATUS[step.status] ?? "pending",
    })),
  });
}

function waitsForOwner(item: MarionCodeTurnItem): boolean {
  return (
    (item.type === "approval_request" || item.type === "user_input_request") &&
    (item.status === "waiting" || item.status === "pending" || item.status === "running")
  );
}

interface BuilderRunView {
  run: MarionCodeRun | null;
  text: string;
  error: string | null;
  usageLimited: boolean;
  waiting: { requestId: string; detail: string } | null;
  usage: CoderRunUsage;
}

class BuilderRunTracker {
  readonly #owns: (run: MarionCodeRun) => boolean;
  readonly #runs = new Map<string, MarionCodeRun>();
  readonly #messages = new Map<string, MarionCodeMessage>();
  readonly #items = new Map<string, MarionCodeTurnItem>();
  readonly #turnTokens = new Map<string, ConversationWorkRunTokens>();
  readonly #turnCosts = new Map<string, number>();
  readonly #followed = new Set<string>();
  readonly #withTurn = new Set<string>();
  #context: { used: number; window: number } | null = null;
  #model: string | null = null;
  #run: MarionCodeRun | null = null;

  constructor(owns: (run: MarionCodeRun) => boolean) {
    this.#owns = owns;
  }

  get run(): MarionCodeRun | null {
    return this.#run;
  }

  runs(): readonly MarionCodeRun[] {
    return [...this.#runs.values()];
  }

  apply(item: MarionCodeStreamItem): void {
    if (item.kind === "snapshot") {
      for (const run of item.snapshot.runs) this.#seeRun(run);
      for (const message of item.snapshot.messages) this.#messages.set(message.id, message);
      for (const turnItem of item.snapshot.turnItems) this.#items.set(turnItem.id, turnItem);
      for (const providerThread of item.snapshot.providerThreads) this.#seeContext(providerThread.contextUsage);
      const runOfAttempt = new Map(item.snapshot.attempts.map((attempt) => [attempt.id, attempt.runId]));
      for (const turn of item.snapshot.providerTurns) {
        const runId = turn.runAttemptId == null ? undefined : runOfAttempt.get(turn.runAttemptId);
        if (runId !== undefined && this.#followed.has(runId)) this.#seeTurn(runId, turn);
      }
      return;
    }
    const event = item.event;
    switch (event.type) {
      case "run":
        this.#seeRun(event.run);
        return;
      case "message":
        this.#messages.set(event.message.id, event.message);
        return;
      case "text-delta": {
        if (event.target === "message") {
          const message = this.#messages.get(event.id);
          if (message?.streaming && message.text.length === event.offset) {
            this.#messages.set(event.id, { ...message, text: message.text + event.chunk, streaming: !event.done });
          }
        }
        const itemId = event.target === "turn-item" ? event.id : event.mirrorItemId;
        if (itemId === undefined) return;
        const previous = this.#items.get(itemId);
        if (previous?.status !== "running") return;
        if (event.target === "message" && previous.messageId !== event.id) return;
        const text = previous.text ?? "";
        if (text.length !== event.offset) return;
        this.#items.set(itemId, {
          ...previous,
          text: text + event.chunk,
          status: event.done ? "completed" : previous.status,
        });
        return;
      }
      case "turn-item":
        this.#items.set(event.item.id, event.item);
        return;
      case "provider-thread":
        this.#seeContext(event.providerThread.contextUsage);
        return;
      case "provider-turn": {
        const runId = event.runId ?? (this.#active() ? this.#run?.id : undefined);
        if (runId !== undefined && this.#followed.has(runId)) this.#seeTurn(runId, event.turn);
        return;
      }
      default:
        return;
    }
  }

  view(): BuilderRunView {
    const run = this.#run;
    const items = run ? this.#itemsOf(run.id) : [];
    const followedItems = [...this.#items.values()].filter(
      (item) => item.runId !== null && this.#followed.has(item.runId),
    );
    const waitingItem = items.findLast(waitsForOwner);
    const failed = items.findLast(
      (item) => item.type === "error" && item.status === "failed" && item.failure !== undefined,
    );
    return {
      run,
      text: run ? this.#finalText(run.id, items) : "",
      error: failed?.failure ? (failed.failure.detail ?? failed.failure.message) : null,
      usageLimited: failed?.failure?.kind === "usage_limit" || failed?.failure?.class === "usage_limit",
      waiting: waitingItem
        ? { requestId: waitingItem.requestId ?? waitingItem.id, detail: ownerRequestText(waitingItem) }
        : null,
      usage: this.#usage(followedItems),
    };
  }

  cutByServer(): boolean {
    const run = this.#run;
    return run?.status === "cancelled" && this.#itemsOf(run.id).some((item) => item.id.endsWith(SERVER_RECOVERY_ITEM));
  }

  continuationCanRetry(): boolean {
    const run = this.#run;
    return run?.status === "failed" && run.restartContinuationOfRunId !== undefined && !this.#withTurn.has(run.id);
  }

  neverStarted(): boolean {
    return this.#run?.startedAt === null;
  }

  forgetRun(): void {
    this.#run = null;
  }

  continuesHostRun(run: MarionCodeRun): boolean {
    let current = run;
    for (let hops = 0; hops < this.#runs.size; hops += 1) {
      if (current.restartContinuationOfRunId === undefined) return isHostBuilderMessage(current.userMessageId);
      const source = this.#runs.get(current.restartContinuationOfRunId);
      if (!source) return false;
      current = source;
    }
    return false;
  }

  toolOpen(): boolean {
    const run = this.#run;
    if (!run) return false;
    for (const item of this.#items.values())
      if (item.runId === run.id && OPEN_TOOL_ITEMS.has(item.type) && ACTIVITY_STATUS[item.status] === undefined)
        return true;
    return false;
  }

  textOf(runId: string): string {
    return this.#finalText(runId, this.#itemsOf(runId));
  }

  waitsBehindAnotherRun(): boolean {
    const own = this.#run;
    if (own !== null && !NOT_STARTED_RUN_STATUSES.has(own.status)) return false;
    for (const run of this.#runs.values())
      if (run.id !== own?.id && !isTerminalRunStatus(run.status) && !NOT_STARTED_RUN_STATUSES.has(run.status))
        return true;
    return false;
  }

  #itemsOf(runId: string): MarionCodeTurnItem[] {
    return [...this.#items.values()].filter((item) => item.runId === runId);
  }

  #active(): boolean {
    return this.#run !== null && !isTerminalRunStatus(this.#run.status);
  }

  #seeRun(run: MarionCodeRun): void {
    this.#runs.set(run.id, run);
    if (this.#run?.id === run.id || (this.#run === null && this.#owns(run))) this.#run = run;
    if (this.#run === null) return;
    this.#followed.add(this.#run.id);
    for (;;) {
      const currentId: string = this.#run.id;
      const next = this.runs().find((candidate) => candidate.restartContinuationOfRunId === currentId);
      if (!next || this.#followed.has(next.id)) return;
      this.#run = next;
      this.#followed.add(next.id);
    }
  }

  #seeTurn(runId: string, turn: MarionCodeProviderTurn): void {
    this.#withTurn.add(runId);
    if (turn.model) this.#model = turn.model;
    this.#seeContext(turn.tokenUsage);
    const usage = turn.turnTokenUsage;
    if (!usage) return;
    if (usage.costUsd !== undefined) this.#turnCosts.set(turn.id, usage.costUsd);
    this.#turnTokens.set(turn.id, {
      input: Math.max(0, (usage.inputTokens ?? 0) - (usage.cachedInputTokens ?? 0) - (usage.cacheCreationTokens ?? 0)),
      cached: usage.cachedInputTokens ?? 0,
      cacheWrite: usage.cacheCreationTokens ?? 0,
      output: usage.outputTokens ?? 0,
      reasoning: usage.reasoningTokens ?? 0,
    });
  }

  #seeContext(usage: { usedTokens: number; maxTokens?: number | null } | null | undefined): void {
    if (!usage?.maxTokens || usage.maxTokens <= 0) return;
    this.#context = { used: Math.max(0, usage.usedTokens), window: usage.maxTokens };
  }

  #finalText(runId: string, items: readonly MarionCodeTurnItem[]): string {
    const message = [...this.#messages.values()].findLast(
      (entry) => entry.role === "assistant" && entry.runId === runId && entry.text.trim() !== "",
    );
    if (message) return message.text;
    return items.findLast((item) => item.type === "assistant_message" && (item.text ?? "").trim() !== "")?.text ?? "";
  }

  #usage(items: readonly MarionCodeTurnItem[]): CoderRunUsage {
    const activity: ConversationWorkRunActivity[] = [];
    for (const item of items) {
      const kind = ACTIVITY_KIND[item.type];
      if (!kind) continue;
      const detail = workRunText(activityDetail(item), WORK_RUN_ACTIVITY_DETAIL_LIMIT);
      if (!detail) continue;
      activity.push({ id: item.id.slice(-200), kind, detail, status: ACTIVITY_STATUS[item.status] ?? "running" });
    }
    const tokens: ConversationWorkRunTokens = { input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0 };
    for (const turn of this.#turnTokens.values()) {
      tokens.input += turn.input;
      tokens.cached += turn.cached;
      tokens.cacheWrite += turn.cacheWrite;
      tokens.output += turn.output;
      tokens.reasoning += turn.reasoning;
    }
    const metered = this.#turnTokens.size > 0;
    const plan = builderPlan(items);
    return {
      model: this.#model,
      context: this.#context,
      usage: metered
        ? {
            tokens,
            costUsd:
              this.#turnCosts.size > 0 ? [...this.#turnCosts.values()].reduce((sum, cost) => sum + cost, 0) : null,
            limit: null,
            taskPercent: tokenIntensity(tokens),
            taskBasis: "tokens",
            sessions: 1 + items.filter((item) => item.type === "subagent").length,
            contextTokens: this.#context?.used ?? null,
          }
        : null,
      ...(activity.length > 0 ? { activity: activity.slice(-WORK_RUN_ACTIVITY_LIMIT) } : {}),
      ...(plan ? { plan } : {}),
    };
  }
}

interface BuilderRunObserver {
  signal: AbortSignal;
  shutdown?: AbortSignal | undefined;
  stallTimeoutMs: number;
  progress: (usage: CoderRunUsage) => void;
}

export interface BuilderThreadStart extends BuilderRunObserver {
  runId: string;
  folder: string;
  title: string;
  prompt: string;
  newThreadPrompt: string;
  threadId: string | null;
  modelSelection: MarionCodeModelSelection;
  runtimeMode: MarionCodeRuntimeMode;
  currentRuntimeMode?: () => MarionCodeRuntimeMode;
  worktree: { baseRef: string; branch: string } | null;
  hostOptions?: MarionCodeHostOptions | undefined;
  threadReady: (thread: { threadId: string; resumed: boolean }) => void;
}

export interface BuilderThreadFollow extends BuilderRunObserver {
  runId: string;
  threadId: string;
}

export interface BuilderThreadOutcome {
  threadId: string | null;
  resumed: boolean;
  status: "completed" | "failed" | "stopped" | "stalled";
  text: string;
  error: string | null;
  usage: CoderRunUsage | null;
  silentMs?: number | undefined;
  usageLimited?: boolean | undefined;
  cutByRestart?: boolean | undefined;
}

export interface ForeignBuilderRun {
  threadId: string;
  ordinal: number;
  status: "completed" | "failed" | "stopped";
  text: string;
  error: string | null;
  model: string | null;
}

export interface BuilderThreadRunner {
  run(start: BuilderThreadStart): Effect.Effect<BuilderThreadOutcome, MarionCodeRequestFailed>;
  follow(start: BuilderThreadFollow): Effect.Effect<BuilderThreadOutcome | null, MarionCodeRequestFailed>;
  watch(threadId: string, afterOrdinal: number, ended: (run: ForeignBuilderRun) => void): { close(): void };
  idle(threadId: string): Effect.Effect<boolean>;
}

const FOREIGN_RUN_STATUS: Readonly<Record<string, ForeignBuilderRun["status"]>> = {
  completed: "completed",
  failed: "failed",
  interrupted: "stopped",
};

interface TrackedRun extends BuilderRunObserver {
  threadId: string;
  resumed: boolean;
  owns: (run: MarionCodeRun) => boolean;
  sendWhenMissing: boolean;
  send: (() => Promise<void>) | null;
}

function runFailure(error: unknown): MarionCodeRequestFailed {
  return error instanceof MarionCodeRequestFailed
    ? error
    : new MarionCodeRequestFailed({
        operation: "run the Builder",
        detail: error instanceof Error ? error.message : String(error),
        retryable: false,
      });
}

export class BuilderThreadRuns implements BuilderThreadRunner {
  readonly #threads: MarionCodeThreads;
  readonly #clock: BuilderClock;

  constructor(threads: MarionCodeThreads, clock: BuilderClock = SYSTEM_CLOCK) {
    this.#threads = threads;
    this.#clock = clock;
  }

  run(start: BuilderThreadStart): Effect.Effect<BuilderThreadOutcome, MarionCodeRequestFailed> {
    return Effect.tryPromise({ try: () => this.#run(start), catch: runFailure });
  }

  follow(start: BuilderThreadFollow): Effect.Effect<BuilderThreadOutcome | null, MarionCodeRequestFailed> {
    return Effect.tryPromise({
      try: async () => {
        if (!(await Effect.runPromise(this.#threads.threadExists(start.threadId)))) return null;
        const prefix = `${BUILDER_MESSAGE_PREFIX}${start.runId}:`;
        return this.#track({
          ...start,
          resumed: true,
          owns: (run) => run.userMessageId.startsWith(prefix),
          sendWhenMissing: false,
          send: null,
        });
      },
      catch: runFailure,
    });
  }

  watch(threadId: string, afterOrdinal: number, ended: (run: ForeignBuilderRun) => void): { close(): void } {
    const tracker = new BuilderRunTracker(() => false);
    let reported = afterOrdinal;
    const sweep = () => {
      const finished = tracker
        .runs()
        .filter((run) => run.ordinal > reported && isTerminalRunStatus(run.status) && !tracker.continuesHostRun(run))
        .sort((left, right) => left.ordinal - right.ordinal);
      for (const run of finished) {
        reported = run.ordinal;
        const status = FOREIGN_RUN_STATUS[run.status];
        if (!status) continue;
        ended({
          threadId,
          ordinal: run.ordinal,
          status,
          text: tracker.textOf(run.id),
          error: status === "failed" ? "The run failed in Marion Code." : null,
          model: run.modelSelection?.model ?? null,
        });
      }
    };
    return this.#threads.subscribeThread(
      threadId,
      {
        item: (item) => {
          tracker.apply(item);
          if (item.kind === "snapshot" || item.event.type === "run") sweep();
        },
        ended: (detail) => logger.warn("Stopped watching a Builder thread.", { threadId, detail }),
      },
      "running",
    );
  }

  idle(threadId: string): Effect.Effect<boolean> {
    return this.#threads.threadRunStatuses(threadId).pipe(
      Effect.timeout(IDLE_CHECK_LIMIT_MS),
      Effect.map((statuses) => statuses.every(isTerminalRunStatus)),
      Effect.catch(() => Effect.succeed(false)),
    );
  }

  async #run(start: BuilderThreadStart): Promise<BuilderThreadOutcome> {
    const threads = this.#threads;
    const newMessageId = () => `${BUILDER_MESSAGE_PREFIX}${start.runId}:${randomUUID()}`;
    let messageId = newMessageId();
    const stoppedEarly = (threadId: string | null, resumed: boolean): BuilderThreadOutcome => ({
      threadId,
      resumed,
      status: "stopped",
      text: "",
      error: null,
      usage: null,
    });
    const projectId = await Effect.runPromise(threads.ensureProject(start.folder));
    if (start.signal.aborted) return stoppedEarly(null, false);
    const resumeId =
      start.threadId !== null && (await Effect.runPromise(threads.threadExists(start.threadId)))
        ? start.threadId
        : null;
    if (start.signal.aborted) return stoppedEarly(null, false);
    const resumed = resumeId !== null;
    const launched = resumeId
      ? null
      : await Effect.runPromise(
          threads.launchThread({
            projectId,
            title: start.title,
            messageId,
            text: start.newThreadPrompt,
            modelSelection: start.modelSelection,
            runtimeMode: start.runtimeMode,
            workspaceStrategy: start.worktree ? { type: "worktree", ...start.worktree } : { type: "root" },
            hostOptions: start.hostOptions,
          }),
        );
    const threadId = launched?.threadId ?? resumeId;
    if (!threadId) throw new Error("Marion Code gave no thread.");
    if (resumed) await Effect.runPromise(threads.setRuntimeMode(threadId, start.runtimeMode));
    const notApplied =
      launched?.notApplied ?? (await Effect.runPromise(threads.setHostOptions(threadId, start.hostOptions ?? {})));
    for (const { option, reason } of notApplied)
      logger.warn("The provider cannot use an option of this Builder run.", { threadId, option, reason });
    start.threadReady({ threadId, resumed });
    const currentMode = start.currentRuntimeMode?.() ?? start.runtimeMode;
    if (!start.shutdown?.aborted && !start.signal.aborted && currentMode !== start.runtimeMode)
      await Effect.runPromise(threads.setRuntimeMode(threadId, currentMode));
    let sent = !resumed;
    const outcome = await this.#track({
      signal: start.signal,
      shutdown: start.shutdown,
      stallTimeoutMs: start.stallTimeoutMs,
      progress: start.progress,
      threadId,
      resumed,
      owns: (run) => run.userMessageId === messageId,
      sendWhenMissing: resumed,
      send: () => {
        if (sent) messageId = newMessageId();
        const text = resumed ? start.prompt : start.newThreadPrompt;
        sent = true;
        return Effect.runPromise(
          threads.dispatchMessage({
            threadId,
            messageId,
            text,
            dispatchMode: { type: "queue_after_active" },
            modelSelection: start.modelSelection,
          }),
        );
      },
    });
    if (outcome === null) throw new Error("The thread did not start the run.");
    return outcome;
  }

  #track(tracked: TrackedRun): Promise<BuilderThreadOutcome | null> {
    const threads = this.#threads;
    const clock = this.#clock;
    const { threadId } = tracked;
    const tracker = new BuilderRunTracker(tracked.owns);
    return new Promise((resolve, reject) => {
      const tickMs = Math.max(250, Math.min(15_000, Math.floor(tracked.stallTimeoutMs / 4)));
      const awake = new AwakeTime(clock, tickMs);
      let settled = false;
      let dispatched = !tracked.sendWhenMissing;
      let ending: "stopped" | "stalled" | null = null;
      let silentMs: number | undefined;
      let lastEventAt = 0;
      let lostAt: number | null = 0;
      let reconnected = tracked.send === null;
      let cut: { runId: string; at: number; limitMs: number; error: string; byRestart: boolean } | null = null;
      let resends = 0;
      let startingRunId: string | null = null;
      let waitingId: string | null = null;
      let progressAt = Number.NEGATIVE_INFINITY;
      let cancelProgress: (() => void) | null = null;
      let cancelGrace: (() => void) | null = null;
      let subscription: MarionCodeThreadSubscription | null = null;
      const interrupted = new Set<string>();

      const cleanup = () => {
        settled = true;
        stopWatchdog();
        cancelProgress?.();
        cancelGrace?.();
        tracked.signal.removeEventListener("abort", onAbort);
        tracked.shutdown?.removeEventListener("abort", detach);
        subscription?.close();
      };
      const finish = (status: BuilderThreadOutcome["status"], error: string | null, cutByRestart = false) => {
        if (settled) return;
        cleanup();
        const view = tracker.view();
        resolve({
          threadId,
          resumed: tracked.resumed,
          status,
          text: view.text,
          error,
          usage: view.usage,
          silentMs,
          usageLimited: view.usageLimited,
          ...(cutByRestart ? { cutByRestart } : {}),
        });
      };
      const fail = (error: unknown) => {
        if (settled) return;
        cleanup();
        reject(error);
      };
      const emit = () => {
        cancelProgress = null;
        if (settled) return;
        progressAt = clock.now();
        const view = tracker.view();
        tracked.progress({ ...view.usage, waitingForOwner: view.waiting?.detail ?? null });
      };
      const schedule = (now: boolean) => {
        if (settled) return;
        const wait = now ? 0 : Math.max(0, PROGRESS_INTERVAL_MS - (clock.now() - progressAt));
        if (wait === 0) {
          cancelProgress?.();
          emit();
          return;
        }
        cancelProgress ??= clock.after(wait, emit);
      };
      const interrupt = () => {
        const run = tracker.run;
        if (settled || ending === null || !run || interrupted.has(run.id)) return;
        const cutRun = tracker.cutByServer();
        if (isTerminalRunStatus(run.status) && !cutRun) return;
        const kind = ending;
        interrupted.add(run.id);
        const stopping =
          run.status === "queued"
            ? threads.cancelQueuedRun(threadId, run.id)
            : threads.interruptRun(
                threadId,
                run.id,
                kind === "stalled"
                  ? "Marion Agent saw no progress for too long."
                  : "The owner stopped the Builder run.",
              );
        Effect.runPromise(stopping)
          .then(() => {
            if (cutRun) finish(kind, null);
          })
          .catch((error: unknown) =>
            logger.warn("Could not interrupt a Builder run in Marion Code.", { threadId, error: toLogValue(error) }),
          );
      };
      const end = (kind: "stopped" | "stalled") => {
        if (settled || ending !== null) return;
        ending = kind;
        if (!dispatched) {
          finish(kind, null);
          return;
        }
        interrupt();
        cancelGrace = clock.after(INTERRUPT_GRACE_MS, () => {
          if (settled) return;
          if (tracker.waitsBehindAnotherRun()) {
            finish(kind, null);
            return;
          }
          Effect.runPromise(threads.stopThread(threadId, "The Builder run did not stop.")).catch((error: unknown) =>
            logger.warn("Could not stop a Builder thread in Marion Code.", { threadId, error: toLogValue(error) }),
          );
          cancelGrace = clock.after(STOP_GRACE_MS, () => finish(kind, null));
        });
      };
      const detach = () => finish("stopped", null);
      const onAbort = () => end("stopped");
      const send = () => {
        dispatched = true;
        lastEventAt = awake.read();
        tracked.send?.().catch(fail);
      };
      const startHeldRun = () => {
        const run = tracker.run;
        if (!reconnected || ending !== null || run?.status !== "queued" || run.queueHeld !== true) return;
        if (startingRunId === run.id || tracker.waitsBehindAnotherRun()) return;
        startingRunId = run.id;
        Effect.runPromise(threads.startQueuedRun(threadId, run.id)).catch((error: unknown) => {
          startingRunId = null;
          logger.warn("Could not start a held Builder run in Marion Code.", { threadId, error: toLogValue(error) });
        });
      };
      const waitForContinuation = (run: MarionCodeRun, limitMs: number, error: string, byRestart: boolean) => {
        if (cut?.runId !== run.id) cut = { runId: run.id, at: awake.read(), limitMs, error, byRestart };
        schedule(false);
      };
      const review = () => {
        const view = tracker.view();
        const run = view.run;
        const waiting = view.waiting?.requestId ?? null;
        const waitingChanged = waiting !== waitingId;
        waitingId = waiting;
        if (run && ending !== null) interrupt();
        if (!run || !isTerminalRunStatus(run.status)) {
          cut = null;
          startHeldRun();
          schedule(waitingChanged);
          return;
        }
        if (tracker.cutByServer()) {
          if (ending === null && tracker.neverStarted() && tracked.send && resends < MESSAGE_RESEND_LIMIT) {
            resends += 1;
            tracker.forgetRun();
            send();
            return;
          }
          waitForContinuation(run, CONTINUATION_LIMIT_MS, sourceText("error.agent.coderServerRestarted"), true);
          return;
        }
        if (run.status === "completed") {
          finish("completed", null);
          return;
        }
        if (run.status !== "failed") {
          finish(ending ?? "stopped", null);
          return;
        }
        const error = view.error ?? "The provider run failed.";
        if (ending === null && !view.usageLimited && tracker.continuationCanRetry()) {
          waitForContinuation(run, CONTINUATION_RETRY_LIMIT_MS, error, false);
          return;
        }
        finish("failed", error);
      };
      const stopWatchdog = clock.every(tickMs, () => {
        if (settled || ending !== null) return;
        const now = awake.read();
        if (lostAt !== null) {
          lastEventAt = now;
          if (now - lostAt < CONNECTION_LOST_LIMIT_MS) return;
          finish(
            "failed",
            sourceText("error.agent.coderConnectionLost", { minutes: Math.round(CONNECTION_LOST_LIMIT_MS / 60_000) }),
          );
          return;
        }
        if (cut !== null) {
          lastEventAt = now;
          if (now - cut.at >= cut.limitMs) finish("failed", cut.error, cut.byRestart);
          return;
        }
        startHeldRun();
        if (tracker.waitsBehindAnotherRun() || waitingId !== null) {
          lastEventAt = now;
          return;
        }
        if (!tracker.run && dispatched && now - lastEventAt > RUN_START_LIMIT_MS) {
          fail(
            new MarionCodeRequestFailed({
              operation: "run the Builder",
              detail: "The thread did not start the run.",
              retryable: false,
            }),
          );
          return;
        }
        const limit = tracker.toolOpen() ? tracked.stallTimeoutMs * OPEN_TOOL_STALL_FACTOR : tracked.stallTimeoutMs;
        if (now - lastEventAt < limit) return;
        silentMs ??= now - lastEventAt;
        end("stalled");
      });
      if (tracked.shutdown?.aborted) {
        detach();
        return;
      }
      tracked.shutdown?.addEventListener("abort", detach, { once: true });
      tracked.signal.addEventListener("abort", onAbort, { once: true });
      subscription = threads.subscribeThread(threadId, {
        connection: (state) => {
          const now = awake.read();
          if (state === "lost") {
            lostAt ??= now;
            reconnected = true;
            return;
          }
          lostAt = null;
          lastEventAt = now;
        },
        item: (item) => {
          if (settled) return;
          if (item.kind === "event") lastEventAt = awake.read();
          tracker.apply(item);
          if (item.kind === "snapshot" && !dispatched) {
            if (ending !== null || tracked.signal.aborted) {
              finish(ending ?? "stopped", null);
              return;
            }
            send();
          }
          if (item.kind === "snapshot" && tracked.send === null && tracker.run === null) {
            cleanup();
            resolve(null);
            return;
          }
          review();
        },
        ended: (detail) => {
          if (ending !== null) finish(ending, null);
          else finish("failed", sourceText("error.agent.coderThreadLost", { detail }));
        },
      });
      if (settled) subscription.close();
      if (tracked.signal.aborted) onAbort();
    });
  }
}
