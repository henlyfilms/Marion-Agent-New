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
const NOT_STARTED_RUN_STATUSES: ReadonlySet<string> = new Set(["preparing", "queued"]);

export function builderStallTimeoutMs(environment: Readonly<Record<string, string | undefined>> = process.env): number {
  const minutes = Number(environment[BUILDER_STALL_MINUTES_ENV]);
  return Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60_000) : BUILDER_STALL_TIMEOUT_MS;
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
      const runId = this.#run?.id;
      if (runId === undefined) return;
      for (const turn of item.snapshot.providerTurns)
        if (turn.runAttemptId != null && runOfAttempt.get(turn.runAttemptId) === runId) this.#seeTurn(turn);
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
      case "turn-item":
        this.#items.set(event.item.id, event.item);
        return;
      case "provider-thread":
        this.#seeContext(event.providerThread.contextUsage);
        return;
      case "provider-turn": {
        const mine = event.runId === null ? this.#active() : event.runId === this.#run?.id;
        if (mine) this.#seeTurn(event.turn);
        return;
      }
      default:
        return;
    }
  }

  view(): BuilderRunView {
    const run = this.#run;
    const items = run ? [...this.#items.values()].filter((item) => item.runId === run.id) : [];
    const waitingItem = items.findLast(waitsForOwner);
    const failed = items.findLast((item) => item.type === "error" && item.failure !== undefined);
    return {
      run,
      text: run ? this.#finalText(run.id, items) : "",
      error: failed?.failure ? (failed.failure.detail ?? failed.failure.message) : null,
      usageLimited: failed?.failure?.kind === "usage_limit",
      waiting: waitingItem
        ? { requestId: waitingItem.requestId ?? waitingItem.id, detail: ownerRequestText(waitingItem) }
        : null,
      usage: this.#usage(items),
    };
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
    return this.#finalText(
      runId,
      [...this.#items.values()].filter((item) => item.runId === runId),
    );
  }

  waitsBehindAnotherRun(): boolean {
    const own = this.#run;
    if (own !== null && !NOT_STARTED_RUN_STATUSES.has(own.status)) return false;
    for (const run of this.#runs.values())
      if (run.id !== own?.id && !isTerminalRunStatus(run.status) && !NOT_STARTED_RUN_STATUSES.has(run.status))
        return true;
    return false;
  }

  #active(): boolean {
    return this.#run !== null && !isTerminalRunStatus(this.#run.status);
  }

  #seeRun(run: MarionCodeRun): void {
    this.#runs.set(run.id, run);
    if (this.#run?.id === run.id || (this.#run === null && this.#owns(run))) this.#run = run;
  }

  #seeTurn(turn: MarionCodeProviderTurn): void {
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

export interface BuilderThreadStart {
  runId: string;
  folder: string;
  title: string;
  prompt: string;
  newThreadPrompt: string;
  threadId: string | null;
  modelSelection: MarionCodeModelSelection;
  runtimeMode: MarionCodeRuntimeMode;
  worktree: { baseRef: string; branch: string } | null;
  hostOptions?: MarionCodeHostOptions | undefined;
  signal: AbortSignal;
  stallTimeoutMs: number;
  threadReady: (thread: { threadId: string; resumed: boolean }) => void;
  progress: (usage: CoderRunUsage) => void;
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
  watch(threadId: string, afterOrdinal: number, ended: (run: ForeignBuilderRun) => void): { close(): void };
}

const FOREIGN_RUN_STATUS: Readonly<Record<string, ForeignBuilderRun["status"]>> = {
  completed: "completed",
  failed: "failed",
  interrupted: "stopped",
};

export class BuilderThreadRuns implements BuilderThreadRunner {
  readonly #threads: MarionCodeThreads;

  constructor(threads: MarionCodeThreads) {
    this.#threads = threads;
  }

  run(start: BuilderThreadStart): Effect.Effect<BuilderThreadOutcome, MarionCodeRequestFailed> {
    return Effect.tryPromise({
      try: () => this.#run(start),
      catch: (error) =>
        error instanceof MarionCodeRequestFailed
          ? error
          : new MarionCodeRequestFailed({
              operation: "run the Builder",
              detail: error instanceof Error ? error.message : String(error),
              retryable: false,
            }),
    });
  }

  watch(threadId: string, afterOrdinal: number, ended: (run: ForeignBuilderRun) => void): { close(): void } {
    const tracker = new BuilderRunTracker(() => false);
    let reported = afterOrdinal;
    const sweep = () => {
      const finished = tracker
        .runs()
        .filter(
          (run) =>
            run.ordinal > reported && isTerminalRunStatus(run.status) && !isHostBuilderMessage(run.userMessageId),
        )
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
    return this.#threads.subscribeThread(threadId, {
      item: (item) => {
        tracker.apply(item);
        if (item.kind === "snapshot" || item.event.type === "run") sweep();
      },
      ended: (detail) => logger.warn("Stopped watching a Builder thread.", { threadId, detail }),
    });
  }

  async #run(start: BuilderThreadStart): Promise<BuilderThreadOutcome> {
    const threads = this.#threads;
    const messageId = `${BUILDER_MESSAGE_PREFIX}${start.runId}:${randomUUID()}`;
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
    for (const { option, reason } of launched?.notApplied ?? [])
      logger.warn("The provider cannot use an option of this Builder run.", { threadId, option, reason });
    if (resumed) await Effect.runPromise(threads.setRuntimeMode(threadId, start.runtimeMode));
    start.threadReady({ threadId, resumed });
    const tracker = new BuilderRunTracker((run) => run.userMessageId === messageId);
    return new Promise<BuilderThreadOutcome>((resolve, reject) => {
      let settled = false;
      let dispatched = !resumed;
      let ending: "stopped" | "stalled" | null = null;
      let silentMs: number | undefined;
      let interruptSent = false;
      let lastEventAt = Date.now();
      let waitingId: string | null = null;
      let progressTimer: ReturnType<typeof setTimeout> | undefined;
      let progressAt = 0;
      let graceTimer: ReturnType<typeof setTimeout> | undefined;
      let subscription: MarionCodeThreadSubscription | null = null;
      const startedAt = Date.now();

      const cleanup = () => {
        settled = true;
        clearInterval(watchdog);
        if (progressTimer !== undefined) clearTimeout(progressTimer);
        if (graceTimer !== undefined) clearTimeout(graceTimer);
        start.signal.removeEventListener("abort", onAbort);
        subscription?.close();
      };
      const finish = (status: BuilderThreadOutcome["status"], error: string | null) => {
        if (settled) return;
        cleanup();
        const view = tracker.view();
        resolve({
          threadId,
          resumed,
          status,
          text: view.text,
          error,
          usage: view.usage,
          silentMs,
          usageLimited: view.usageLimited,
        });
      };
      const fail = (error: unknown) => {
        if (settled) return;
        cleanup();
        reject(error);
      };
      const emit = () => {
        progressTimer = undefined;
        if (settled) return;
        progressAt = Date.now();
        const view = tracker.view();
        start.progress({ ...view.usage, waitingForOwner: view.waiting?.detail ?? null });
      };
      const schedule = (now: boolean) => {
        if (settled) return;
        const wait = now ? 0 : Math.max(0, PROGRESS_INTERVAL_MS - (Date.now() - progressAt));
        if (wait === 0) {
          if (progressTimer !== undefined) clearTimeout(progressTimer);
          emit();
          return;
        }
        if (progressTimer === undefined) progressTimer = setTimeout(emit, wait);
      };
      const interrupt = () => {
        const run = tracker.run;
        if (settled || interruptSent || ending === null || !run || isTerminalRunStatus(run.status)) return;
        interruptSent = true;
        if (run.status === "queued") {
          Effect.runPromise(threads.cancelQueuedRun(threadId, run.id)).catch((error: unknown) =>
            logger.warn("Could not cancel a queued Builder run in Marion Code.", {
              threadId,
              error: toLogValue(error),
            }),
          );
          return;
        }
        const reason =
          ending === "stalled" ? "Marion Agent saw no progress for too long." : "The owner stopped the Builder run.";
        Effect.runPromise(threads.interruptRun(threadId, run.id, reason)).catch((error: unknown) =>
          logger.warn("Could not interrupt a Builder run in Marion Code.", { threadId, error: toLogValue(error) }),
        );
      };
      const end = (kind: "stopped" | "stalled") => {
        if (settled || ending !== null) return;
        ending = kind;
        interrupt();
        graceTimer = setTimeout(() => {
          if (settled) return;
          if (tracker.waitsBehindAnotherRun()) {
            finish(kind, null);
            return;
          }
          Effect.runPromise(threads.stopThread(threadId, "The Builder run did not stop.")).catch((error: unknown) =>
            logger.warn("Could not stop a Builder thread in Marion Code.", { threadId, error: toLogValue(error) }),
          );
          graceTimer = setTimeout(() => finish(kind, null), STOP_GRACE_MS);
        }, INTERRUPT_GRACE_MS);
      };
      const onAbort = () => end("stopped");
      const dispatch = () => {
        if (dispatched) return;
        dispatched = true;
        Effect.runPromise(
          threads.dispatchMessage({
            threadId,
            messageId,
            text: start.prompt,
            dispatchMode: { type: "queue_after_active" },
            modelSelection: start.modelSelection,
          }),
        ).catch(fail);
      };
      const review = () => {
        const view = tracker.view();
        const run = view.run;
        const waiting = view.waiting?.requestId ?? null;
        const waitingChanged = waiting !== waitingId;
        waitingId = waiting;
        if (run && ending !== null) interrupt();
        if (run && isTerminalRunStatus(run.status)) {
          if (run.status === "completed") finish("completed", null);
          else if (run.status === "failed") finish("failed", view.error ?? "The provider run failed.");
          else finish(ending ?? "stopped", null);
          return;
        }
        schedule(waitingChanged);
      };
      const watchdog = setInterval(
        () => {
          if (settled || ending !== null) return;
          const now = Date.now();
          if (tracker.waitsBehindAnotherRun()) {
            lastEventAt = now;
            return;
          }
          if (
            !tracker.run &&
            dispatched &&
            now - startedAt > RUN_START_LIMIT_MS &&
            now - lastEventAt > RUN_START_LIMIT_MS
          ) {
            fail(
              new MarionCodeRequestFailed({
                operation: "run the Builder",
                detail: "The thread did not start the run.",
                retryable: false,
              }),
            );
            return;
          }
          if (waitingId !== null) {
            lastEventAt = now;
            return;
          }
          const limit = tracker.toolOpen() ? start.stallTimeoutMs * OPEN_TOOL_STALL_FACTOR : start.stallTimeoutMs;
          if (now - lastEventAt < limit) return;
          silentMs ??= now - lastEventAt;
          end("stalled");
        },
        Math.max(250, Math.min(15_000, Math.floor(start.stallTimeoutMs / 4))),
      );
      start.signal.addEventListener("abort", onAbort, { once: true });
      subscription = threads.subscribeThread(threadId, {
        item: (item) => {
          if (settled) return;
          if (item.kind === "event") lastEventAt = Date.now();
          tracker.apply(item);
          if (item.kind === "snapshot") dispatch();
          review();
        },
        ended: (detail) =>
          fail(new MarionCodeRequestFailed({ operation: "follow the thread", detail, retryable: false })),
      });
      if (settled) subscription.close();
      if (start.signal.aborted) onAbort();
    });
  }
}
