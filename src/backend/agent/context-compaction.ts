import { randomUUID } from "node:crypto";
import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import type {
  AgentContextCategoryUsage,
  AgentContextCompactionReason,
  AgentContextState,
  AgentSummary,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger } from "@marion/logging";
import { Effect, Schema } from "effect";
import type { AgentClient, AgentProvider } from "../agent-client";
import { causeHelpers } from "../effect-boundary";
import { decodeRecordResponse, getRecord } from "../protocol";
import { finiteNumberOrNull } from "./account-usage";
import { AutoCompactionLedger } from "./auto-compaction-ledger";
import { CacheExpiryCompaction } from "./cache-expiry-compaction";
import type { FailureContext } from "./failure-signal";
import type { ProviderPort } from "./provider-runtime";
import type { ThreadOperationFailed } from "./thread-lifecycle";

interface ThreadContextBudget {
  usedTokens: number;
  contextWindow: number;
  pending: boolean;
  phase: "idle" | "requested" | "running" | "stopping";
  compactionTurnId: string | null;
  lastCompactedTokens: number | null;
  ineffectiveCompactions: number;
  failedCompactions: number;
  awaitingUsage: boolean;
  compactionResultTokens: number | null;
  repeatedCompactions: number;
}

const logger = createMarionLogger("context-compaction");

export const CONTEXT_COMPACTION_THRESHOLD = 0.8;
export const CONTEXT_COMPACTION_MAX_TOKENS = 120_000;
const INEFFECTIVE_COMPACTION_SHARE = CONTEXT_COMPACTION_THRESHOLD - 0.1;
const MINIMUM_GROWTH_SHARE = 0.05;
const INEFFECTIVE_COMPACTION_LIMIT = 2;
const FAILED_COMPACTION_LIMIT = 2;
const REPEATED_COMPACTION_LIMIT = 2;
export const CONTEXT_ROTATION_ACTIVE_TOKENS = 100_000;
export const CONTEXT_ROTATION_SHARE = 0.6;
export const CONTEXT_ROTATION_COMPACTION_LIMIT = 1;
export const CONTEXT_REVIEW_ACTIVE_TOKENS = 75_000;
export const CONTEXT_REVIEW_SHARE = 0.4;
export const AUTOMATIC_COMPACTION_LIMIT = 1;

export type ContextRotationAdvice =
  | { kind: "none" }
  | { kind: "review"; usedTokens: number; compactions: number }
  | { kind: "rotate"; reason: "active-context" | "compacted"; usedTokens: number; compactions: number };

export interface ContextRotationInput {
  usedTokens: number;
  contextWindow: number;
  compactions: number;
}

function windowLimit(contextWindow: number, tokens: number, share: number): number {
  if (!Number.isFinite(contextWindow) || contextWindow <= 1) return tokens;
  return Math.min(tokens, Math.floor(contextWindow * share));
}

export function contextReviewTokens(contextWindow: number): number {
  return windowLimit(contextWindow, CONTEXT_REVIEW_ACTIVE_TOKENS, CONTEXT_REVIEW_SHARE);
}

export function contextRotationTokens(contextWindow: number): number {
  return windowLimit(contextWindow, CONTEXT_ROTATION_ACTIVE_TOKENS, CONTEXT_ROTATION_SHARE);
}

export function contextRotationAdvice({
  usedTokens,
  contextWindow,
  compactions,
}: ContextRotationInput): ContextRotationAdvice {
  if (usedTokens > contextRotationTokens(contextWindow))
    return { kind: "rotate", reason: "active-context", usedTokens, compactions };
  if (compactions >= CONTEXT_ROTATION_COMPACTION_LIMIT)
    return { kind: "rotate", reason: "compacted", usedTokens, compactions };
  if (usedTokens > contextReviewTokens(contextWindow)) return { kind: "review", usedTokens, compactions };
  return { kind: "none" };
}

export function effectiveCompactionTokens(contextWindow: number): number {
  return Math.min(Math.floor(contextWindow * CONTEXT_COMPACTION_THRESHOLD), CONTEXT_COMPACTION_MAX_TOKENS);
}

/** The share of the window at which Marion compacts a session, for the context meter. */
export function effectiveCompactionShare(contextWindow: number): number {
  return effectiveCompactionTokens(contextWindow) / contextWindow;
}

/**
 * Scales a share that was tuned for the 80% threshold to the effective ceiling, so the other limits keep
 * their distance from it: 0.7 of an uncapped window is 87.5% of the ceiling, also on a capped 1M window.
 */
function ceilingTokens(contextWindow: number, share: number): number {
  return effectiveCompactionTokens(contextWindow) * (share / CONTEXT_COMPACTION_THRESHOLD);
}

/** A compaction that leaves the session at or above this many tokens did not free enough room. */
function ineffectiveCompactionTokens(contextWindow: number): number {
  return ceilingTokens(contextWindow, INEFFECTIVE_COMPACTION_SHARE);
}

function minimumGrowth(contextWindow: number): number {
  return Math.max(1_024, Math.floor(ceilingTokens(contextWindow, MINIMUM_GROWTH_SHARE)));
}

function unknownBudget(): ThreadContextBudget {
  return {
    usedTokens: 0,
    contextWindow: 1,
    pending: false,
    phase: "idle",
    compactionTurnId: null,
    lastCompactedTokens: null,
    ineffectiveCompactions: 0,
    failedCompactions: 0,
    awaitingUsage: false,
    compactionResultTokens: null,
    repeatedCompactions: 0,
  };
}

function stopped(budget: ThreadContextBudget): boolean {
  return (
    budget.ineffectiveCompactions >= INEFFECTIVE_COMPACTION_LIMIT || budget.failedCompactions >= FAILED_COMPACTION_LIMIT
  );
}
const RETRY_COMPACTION_SHARE = 0.5;
const CHARACTERS_PER_TOKEN = 4;
const CONTEXT_COMPACTION_TIMEOUT_MS = 120_000;
const CONTEXT_COMPACTION_RUN_FACTOR = 10;
const CONTEXT_COMPACTION_RETRY_FACTOR = 5;
export const USAGE_CHANGE_DELAY_MS = 250;

/** The part of the agent store that compaction reads. */
export interface ContextCompactionStore {
  list(): AgentSummary[];
  readonly database: {
    activeProviderSession(threadId: string, provider: AgentProvider): { externalSessionId: string } | null;
  };
}

export interface ContextCompactionOptions {
  timeoutMs?: number | undefined;
  cacheExpiryDelayMs?: number | undefined;
  cacheExpiryEnabled?: (() => boolean) | undefined;
  store: ContextCompactionStore;
  providers: ProviderPort;
  emitError(code: string, error: unknown, agentId?: string, context?: FailureContext): void;
  scheduleDrain(agentId: string): void;
  rotateSession(
    agentId: string,
    client: AgentClient,
    threadId: string,
  ): Effect.Effect<string | null, ThreadOperationFailed>;
  loadSession(agentId: string, client: AgentClient, threadId: string): Effect.Effect<boolean, ThreadOperationFailed>;
  rotatesSession(agentId: string, threadId: string): boolean;
  isStopping(): boolean;
  changed?(): void;
  compacted?(threadId: string): void;
  compactBeforeCacheExpiry?(agentId: string, threadId: string): void;
  automaticCompactions?: AutoCompactionLedger | undefined;
  reporterChat?(agentId: string, threadId: string): string | null;
}

export function compactsOnRequest(mode: AgentClient["contextCompaction"]): boolean {
  return mode === "events" || mode === "request" || mode === "handoff";
}

function compactsInSession(client: AgentClient): boolean {
  return (
    client.contextCompaction === "events" ||
    client.contextCompaction === "request" ||
    (client.contextCompaction === "native" && client.compactsOnDemand === true)
  );
}

/** Marion compacts this client's sessions when they reach the token budget. */
export function compactsOnBudget(
  client: Pick<AgentClient, "contextCompaction" | "compactsOnDemand"> | null | undefined,
): boolean {
  if (!client) return false;
  return (
    compactsOnRequest(client.contextCompaction) ||
    (client.contextCompaction === "native" && client.compactsOnDemand === true)
  );
}

function compactsWhenAsked(client: AgentClient, reason: AgentContextCompactionReason | undefined): boolean {
  return compactsOnBudget(client) || (reason !== undefined && client.compactsOnDemand === true);
}

interface CompactionHold {
  agentId: string;
  client: AgentClient | null;
  turnId: string | null;
}

interface RefusalHold {
  agentId: string;
  client: AgentClient;
  timer: NodeJS.Timeout;
}

export class ContextCompaction {
  readonly #store: ContextCompactionStore;
  readonly #providers: ProviderPort;
  readonly #emitError: (code: string, error: unknown, agentId?: string, context?: FailureContext) => void;
  readonly #scheduleDrain: (agentId: string) => void;
  readonly #rotateSession: ContextCompactionOptions["rotateSession"];
  readonly #loadSession: ContextCompactionOptions["loadSession"];
  readonly #rotatesSession: ContextCompactionOptions["rotatesSession"];
  readonly #isStopping: () => boolean;
  readonly #budgets = new Map<string, ThreadContextBudget>();
  readonly #compacting = new Map<string, CompactionHold>();
  readonly #refusals = new Map<string, RefusalHold>();
  readonly #timeoutMs: number;
  readonly #runTimeoutMs: number;
  readonly #retryTimeoutMs: number;
  readonly #graceMs: number;
  readonly #display = new Map<string, Omit<AgentContextState, "agentId" | "threadId">>();
  readonly #awaitingPostCompaction = new Set<string>();
  readonly #usageWhileCompacting = new Map<string, NonNullable<AgentContextState["usage"]>>();
  readonly #estimating = new Set<string>();
  readonly #durations = new Map<string, number>();
  readonly #changed: () => void;
  readonly #compacted: (threadId: string) => void;
  readonly #timers = new Map<string, NodeJS.Timeout>();
  readonly #deadlines = new Map<string, number>();
  readonly #retriedThreads = new Set<string>();
  readonly #reasons = new Map<string, AgentContextCompactionReason>();
  readonly #cacheExpiry: CacheExpiryCompaction;
  readonly #compactionCounts = new Map<string, number>();
  readonly #rotationWarnings = new Map<string, Set<string>>();
  readonly #automaticCompactions: AutoCompactionLedger;
  readonly #automaticReservations = new Map<string, string>();
  readonly #reporterChat: (agentId: string, threadId: string) => string | null;
  #usageTimer: NodeJS.Timeout | null = null;

  constructor(options: ContextCompactionOptions) {
    this.#changed = options.changed ?? (() => {});
    this.#compacted = options.compacted ?? (() => {});
    this.#timeoutMs = options.timeoutMs ?? CONTEXT_COMPACTION_TIMEOUT_MS;
    this.#runTimeoutMs = this.#timeoutMs * CONTEXT_COMPACTION_RUN_FACTOR;
    this.#retryTimeoutMs = this.#timeoutMs * CONTEXT_COMPACTION_RETRY_FACTOR;
    this.#graceMs = Math.ceil(this.#timeoutMs / 4);
    this.#store = options.store;
    this.#providers = options.providers;
    this.#emitError = options.emitError;
    this.#scheduleDrain = options.scheduleDrain;
    this.#rotateSession = options.rotateSession;
    this.#loadSession = options.loadSession;
    this.#rotatesSession = options.rotatesSession;
    this.#isStopping = options.isStopping;
    this.#automaticCompactions = options.automaticCompactions ?? new AutoCompactionLedger(null);
    this.#reporterChat = options.reporterChat ?? ((agentId, threadId) => this.#mainReporterChat(agentId, threadId));
    this.#cacheExpiry = new CacheExpiryCompaction({
      usedTokens: (threadId) => this.#display.get(threadId)?.usage?.usedTokens ?? null,
      start: (agentId, threadId) => options.compactBeforeCacheExpiry?.(agentId, threadId),
      delayMs: options.cacheExpiryDelayMs,
      enabled: options.cacheExpiryEnabled,
    });
  }

  get runTimeoutMs(): number {
    return this.#runTimeoutMs;
  }

  #mainReporterChat(agentId: string, threadId: string): string | null {
    const agent = this.#store.list().find((candidate) => candidate.id === agentId);
    if (!agent?.threadId) return null;
    const session = this.#store.database.activeProviderSession(agent.threadId, agent.provider);
    return session?.externalSessionId === threadId ? agent.threadId : null;
  }

  #chatKey(agentId: string, threadId: string): string | null {
    const chat = this.#reporterChat(agentId, threadId);
    return chat === null ? null : `${agentId}/${chat}`;
  }

  automaticCompactionUsed(agentId: string, threadId: string): boolean {
    const chat = this.#chatKey(agentId, threadId);
    return chat !== null && this.#automaticCompactions.completed(chat);
  }

  snapshot(): AgentContextState[] {
    return this.#store.list().flatMap((agent) => {
      const session = agent.threadId
        ? this.#store.database.activeProviderSession(agent.threadId, agent.provider)
        : null;
      const display = session ? this.#display.get(session.externalSessionId) : null;
      if (!display || !agent.threadId || !session) return [];
      return [
        {
          agentId: agent.id,
          threadId: agent.threadId,
          usage: this.#truthfulUsage(agent.id, session.externalSessionId, display.usage),
          compaction: display.compaction,
        },
      ];
    });
  }

  threadSnapshot(threads: Array<{ id: string; threadId: string }>): AgentContextState[] {
    if (this.#display.size === 0) return [];
    const agents = new Map(this.#store.list().map((agent) => [agent.id, agent]));
    return threads
      .flatMap(({ id: agentId, threadId }) => {
        const agent = agents.get(agentId);
        const session = agent ? this.#store.database.activeProviderSession(threadId, agent.provider) : null;
        const display = session ? this.#display.get(session.externalSessionId) : null;
        if (!agent || !display || !session) return [];
        // A task thread of a handoff client cannot rotate its session, so it never compacts.
        const handoff = this.#providers.clientForAgent(agent)?.contextCompaction === "handoff";
        const usage = display.usage && handoff ? { ...display.usage, autoCompactAt: null } : display.usage;
        return [
          {
            agentId,
            threadId,
            usage: this.#truthfulUsage(agentId, session.externalSessionId, usage),
            compaction: display.compaction,
          },
        ];
      })
      .slice(0, INPUT_LIMITS.agents * INPUT_LIMITS.agentTasks);
  }

  #truthfulUsage(
    agentId: string,
    externalThreadId: string,
    usage: AgentContextState["usage"],
  ): AgentContextState["usage"] {
    if (usage === null || usage.autoCompactAt === null) return usage;
    if (!this.automaticCompactionUsed(agentId, externalThreadId)) return usage;
    return { ...usage, autoCompactAt: null, autoCompactUsed: true };
  }

  observeUsage(
    threadId: string,
    usedTokens: number,
    windowTokens: number,
    nativeManaged: boolean,
    autoCompactAt: number | null,
    estimated = false,
    categories?: AgentContextCategoryUsage[],
  ): void {
    if (!Number.isFinite(usedTokens) || usedTokens < 0 || !Number.isFinite(windowTokens) || windowTokens <= 0) return;
    const display = this.#display.get(threadId) ?? { usage: null, compaction: null };
    const previous = display.usage;
    display.usage = {
      usedTokens,
      windowTokens,
      nativeManaged,
      autoCompactAt,
      estimated,
      ...(categories ? { categories } : {}),
    };
    if (display.compaction?.status === "running") this.#usageWhileCompacting.set(threadId, display.usage);
    const after = display.compaction?.status === "completed" && this.#awaitingPostCompaction.delete(threadId);
    if (after && display.compaction) display.compaction.afterTokens = usedTokens;
    this.#display.set(threadId, display);
    if (after || JSON.stringify(previous) !== JSON.stringify(display.usage)) this.#scheduleUsageChange();
  }

  #scheduleUsageChange(): void {
    if (this.#isStopping()) return;
    this.#usageTimer ??= setTimeout(() => {
      this.#usageTimer = null;
      this.#changed();
    }, USAGE_CHANGE_DELAY_MS);
  }

  #emitChanged(): void {
    if (this.#usageTimer) clearTimeout(this.#usageTimer);
    this.#usageTimer = null;
    this.#changed();
  }

  observeCompaction(
    threadId: string,
    status: "running" | "completed" | "failed",
    tokenComparison: "context" | "none" = "context",
  ): void {
    const display = this.#display.get(threadId) ?? { usage: null, compaction: null };
    if (status === "running" && display.compaction?.status === "running") return;
    if (status !== "completed") this.#usageWhileCompacting.delete(threadId);
    const previous =
      status === "running"
        ? display.compaction?.status === "running"
          ? display.compaction
          : null
        : display.compaction;
    const startedAt = previous ? previous.startedAt : Date.now();
    const expectedMs = this.#durations.get(threadId);
    const reason = previous ? previous.reason : this.#reasons.get(threadId);
    const compaction: NonNullable<typeof display.compaction> = {
      id: previous ? previous.id : randomUUID(),
      startedAt,
      status,
      ...(expectedMs === undefined ? {} : { expectedMs }),
      ...(reason === undefined ? {} : { reason }),
      ...(previous ?? {}),
    };
    compaction.status = status;
    display.compaction = compaction;
    const before = previous ? previous.beforeTokens : display.usage?.usedTokens;
    if (tokenComparison === "none") {
      delete compaction.beforeTokens;
      delete compaction.afterTokens;
    } else if (before !== undefined) compaction.beforeTokens = before;
    this.#awaitingPostCompaction.delete(threadId);
    if (tokenComparison === "context" && status === "running") this.#estimating.add(threadId);
    else this.#estimating.delete(threadId);
    if (tokenComparison === "context" && status === "completed" && compaction.afterTokens === undefined)
      this.#awaitingPostCompaction.add(threadId);
    if (status === "completed" && previous?.status === "running")
      this.#durations.set(threadId, Math.max(1, Date.now() - startedAt));
    if (status === "completed" && previous?.status !== "completed")
      this.#compactionCounts.set(threadId, this.compactionCount(threadId) + 1);
    this.#display.set(threadId, display);
    this.#emitChanged();
    if (status === "completed") this.#compacted(threadId);
  }

  abandonCompaction(threadId: string): void {
    if (this.#display.get(threadId)?.compaction?.status === "running") this.observeCompaction(threadId, "failed");
  }

  beginTurn(threadId: string): void {
    this.#awaitingPostCompaction.delete(threadId);
    this.#cacheExpiry.cancel(threadId);
  }

  threadIdle(agentId: string, threadId: string, client: AgentClient): void {
    if (!compactsInSession(client) || this.#compacting.has(threadId)) return;
    this.#cacheExpiry.idle(agentId, threadId, client.promptCacheTtlMs?.(threadId) ?? null);
  }

  requested(threadId: string): boolean {
    return this.#compacting.has(threadId);
  }

  mayDrain(agentId: string): boolean {
    return this.heldThreads(agentId).length === 0;
  }

  heldThreads(agentId: string): string[] {
    const held = new Set<string>();
    for (const [threadId, compaction] of this.#compacting) if (compaction.agentId === agentId) held.add(threadId);
    for (const [threadId, hold] of this.#refusals) if (hold.agentId === agentId) held.add(threadId);
    return [...held];
  }

  updateBudget(threadId: string, params: unknown, agentId?: string): void {
    const usage = getRecord(params, "tokenUsage");
    const last = getRecord(usage, "last");
    const usedTokens = finiteNumberOrNull(last?.totalTokens);
    const contextWindow = finiteNumberOrNull(usage?.modelContextWindow);
    if (usedTokens === null || usedTokens < 0 || contextWindow === null || contextWindow <= 0) return;

    if (this.#estimating.has(threadId)) return;

    const budget = this.#budgets.get(threadId) ?? {
      usedTokens,
      contextWindow,
      pending: false,
      phase: "idle" as const,
      compactionTurnId: null,
      lastCompactedTokens: null,
      ineffectiveCompactions: 0,
      failedCompactions: 0,
      awaitingUsage: false,
      compactionResultTokens: null,
      repeatedCompactions: 0,
    };
    budget.usedTokens = usedTokens;
    budget.contextWindow = contextWindow;
    this.#budgets.set(threadId, budget);
    const afterCompaction = budget.awaitingUsage || this.#awaitingPostCompaction.has(threadId);
    budget.awaitingUsage = false;
    if (afterCompaction) {
      budget.compactionResultTokens = usedTokens;
      this.#checkCompaction(budget, agentId);
    }

    const pressured = usedTokens >= effectiveCompactionTokens(contextWindow);
    if (!pressured) {
      budget.pending = false;
      budget.lastCompactedTokens = null;
      budget.failedCompactions = 0;
      if (usedTokens < ineffectiveCompactionTokens(contextWindow)) budget.ineffectiveCompactions = 0;
      return;
    }
    if (budget.phase !== "idle") return;
    if (stopped(budget)) {
      budget.pending = false;
      return;
    }

    if (budget.lastCompactedTokens !== null && usedTokens < budget.lastCompactedTokens + minimumGrowth(contextWindow)) {
      return;
    }
    budget.pending = true;
  }

  retrying(threadId: string): boolean {
    const budget = this.#budgets.get(threadId);
    if (
      !budget ||
      budget.contextWindow <= 1 ||
      budget.usedTokens < ceilingTokens(budget.contextWindow, RETRY_COMPACTION_SHARE) ||
      stopped(budget) ||
      budget.awaitingUsage
    )
      return false;
    if (budget.phase === "idle") budget.pending = true;
    return true;
  }

  expectInput(threadId: string, characters: number): void {
    const budget = this.#budgets.get(threadId);
    if (
      !budget ||
      budget.pending ||
      budget.phase !== "idle" ||
      budget.contextWindow <= 1 ||
      stopped(budget) ||
      (budget.lastCompactedTokens !== null && budget.usedTokens <= budget.lastCompactedTokens)
    )
      return;
    const estimated = budget.usedTokens + Math.ceil(characters / CHARACTERS_PER_TOKEN);
    if (estimated < effectiveCompactionTokens(budget.contextWindow)) return;
    budget.pending = true;
    logger.info("The next input fills the session, so it compacts first.", {
      usedPercent: Math.round((budget.usedTokens / budget.contextWindow) * 100),
      estimatedPercent: Math.round((estimated / budget.contextWindow) * 100),
    });
  }

  repeatsCompaction(threadId: string): boolean {
    const budget = this.#budgets.get(threadId);
    if (!budget || budget.compactionResultTokens === null || budget.contextWindow <= 1) return false;
    const grown = budget.usedTokens - budget.compactionResultTokens >= minimumGrowth(budget.contextWindow);
    budget.compactionResultTokens = null;
    budget.repeatedCompactions = grown ? 0 : budget.repeatedCompactions + 1;
    if (!grown)
      logger.warn("The provider compacted again with no growth since the last compaction.", {
        usedPercent: Math.round((budget.usedTokens / budget.contextWindow) * 100),
        repeatedCompactions: budget.repeatedCompactions,
      });
    return budget.repeatedCompactions >= REPEATED_COMPACTION_LIMIT;
  }

  compactionCount(threadId: string): number {
    return this.#compactionCounts.get(threadId) ?? 0;
  }

  rotationAdvice(threadId: string, agentId?: string): ContextRotationAdvice {
    const budget = this.#budgets.get(threadId);
    const usage = this.#display.get(threadId)?.usage;
    const usedTokens = budget && budget.contextWindow > 1 ? budget.usedTokens : (usage?.usedTokens ?? 0);
    const contextWindow = budget && budget.contextWindow > 1 ? budget.contextWindow : (usage?.windowTokens ?? 0);
    const automatic = agentId !== undefined && this.automaticCompactionUsed(agentId, threadId) ? 1 : 0;
    const compactions = Math.max(this.compactionCount(threadId), automatic);
    return contextRotationAdvice({ usedTokens, contextWindow, compactions });
  }

  guardResume(agentId: string, threadId: string): ContextRotationAdvice {
    const advice = this.rotationAdvice(threadId, agentId);
    if (advice.kind === "none") return advice;
    const warning = advice.kind === "review" ? "review" : advice.reason;
    const warned = this.#rotationWarnings.get(threadId) ?? new Set<string>();
    if (warned.has(warning)) return advice;
    warned.add(warning);
    this.#rotationWarnings.set(threadId, warned);
    logger.warn("A new task resumes a large or compacted session.", {
      reason: warning,
      usedTokens: advice.usedTokens,
      compactions: advice.compactions,
    });
    const tokens = String(Math.round(advice.usedTokens / 1000));
    if (advice.kind === "review") {
      this.#emitError(
        "context_review_recommended",
        sourceText("error.backend.contextReviewCheckpoint", { tokens }),
        agentId,
        { severity: "warning" },
      );
      return advice;
    }
    const message =
      advice.reason === "active-context"
        ? sourceText("error.backend.contextRotationActive", { tokens })
        : this.automaticCompactionUsed(agentId, threadId)
          ? sourceText("error.backend.contextRotationAutoCompacted")
          : sourceText("error.backend.contextRotationCompacted");
    this.#emitError("context_rotation_recommended", message, agentId, { severity: "warning" });
    return advice;
  }

  usedPercent(threadId: string): number | null {
    const budget = this.#budgets.get(threadId);
    return budget && budget.contextWindow > 1 ? Math.round((budget.usedTokens / budget.contextWindow) * 100) : null;
  }

  #checkCompaction(budget: ThreadContextBudget, agentId: string | undefined): void {
    const ceiling = effectiveCompactionTokens(budget.contextWindow);
    if (budget.usedTokens < ineffectiveCompactionTokens(budget.contextWindow)) {
      budget.ineffectiveCompactions = 0;
      return;
    }
    budget.ineffectiveCompactions += 1;
    const percent = Math.round((budget.usedTokens / budget.contextWindow) * 100);
    logger.warn("A compaction left the session almost full.", {
      usedPercent: percent,
      contextWindow: budget.contextWindow,
      compactionTokens: ceiling,
      ineffectiveCompactions: budget.ineffectiveCompactions,
    });
    if (budget.ineffectiveCompactions === INEFFECTIVE_COMPACTION_LIMIT)
      this.#emitError(
        "context_compaction_ineffective",
        sourceText("error.backend.contextCompactionIneffective", { percent: String(percent) }),
        agentId,
      );
  }

  #countFailure(threadId: string, agentId: string): void {
    const budget = this.#budgets.get(threadId);
    if (!budget) return;
    budget.failedCompactions += 1;
    logger.warn("A compaction failed.", { failedCompactions: budget.failedCompactions });
    if (budget.failedCompactions === FAILED_COMPACTION_LIMIT)
      this.#emitError("context_compaction_stopped", sourceText("error.backend.contextCompactionStopped"), agentId);
  }

  contextInputCharacters(threadId: string): number {
    const budget = this.#budgets.get(threadId);
    return budget && budget.contextWindow > 1 ? Math.min(120_000, Math.floor(budget.contextWindow * 2)) : 120_000;
  }

  reserve(
    agentId: string,
    threadId: string,
    manual = false,
    turnId: string | null = null,
    reason?: AgentContextCompactionReason,
  ): boolean {
    const agent = this.#store.list().find((candidate) => candidate.id === agentId);
    const client = agent ? this.#providers.clientForAgent(agent) : null;
    if (!agent || !client || !compactsWhenAsked(client, reason)) return false;
    if (client.contextCompaction === "handoff" && !this.#rotatesSession(agentId, threadId)) return false;
    const automatic = !manual || reason === "cacheExpiry";
    const chat = automatic ? this.#chatKey(agentId, threadId) : null;
    if (automatic && (chat === null || this.#automaticCompactions.used(chat))) return false;
    const budget = this.#budgets.get(threadId) ?? (manual ? unknownBudget() : undefined);
    if (!(budget?.pending || (manual && budget)) || budget.phase !== "idle" || this.#compacting.has(threadId)) {
      return false;
    }
    if (chat !== null) {
      if (!this.#automaticCompactions.reserve(chat)) return false;
      this.#automaticReservations.set(threadId, chat);
    }
    this.#budgets.set(threadId, budget);
    budget.phase = "requested";
    this.#compacting.set(threadId, { agentId, client: null, turnId });
    if (reason) this.#reasons.set(threadId, reason);
    this.observeCompaction(threadId, "running");
    return true;
  }

  dropReservation(agentId: string, threadId: string, turnId: string): void {
    const compaction = this.#compacting.get(threadId);
    if (compaction?.turnId === turnId && compaction.agentId === agentId) this.#abandon(agentId, threadId);
  }

  readonly request = Effect.fn("ContextCompaction.request")(function* (
    this: ContextCompaction,
    agentId: string,
    threadId: string,
  ) {
    const reservation = this.#compacting.get(threadId);
    if (reservation) reservation.turnId = null;
    const budget = this.#budgets.get(threadId);
    const agent = this.#store.list().find((candidate) => candidate.id === agentId);
    const client = agent ? this.#providers.clientForAgent(agent) : null;
    if (
      budget?.phase !== "requested" ||
      !agent ||
      !client ||
      !compactsWhenAsked(client, this.#reasons.get(threadId)) ||
      !this.#providers.isReady()
    ) {
      if (budget?.phase === "requested") this.observeCompaction(threadId, "failed");
      this.#release(agentId, threadId);
      return;
    }
    if (client.contextCompaction === "handoff") {
      yield* this.#rotate(agentId, threadId, client);
      return;
    }

    const hold: CompactionHold = { agentId, client, turnId: null };
    this.#compacting.set(threadId, hold);
    const runsInRequest = client.contextCompaction === "request";

    yield* this.#loadSession(agentId, client, threadId)
      .pipe(
        Effect.flatMap((loaded) => {
          if (this.#compacting.get(threadId) !== hold || this.#budgets.get(threadId) !== budget)
            return Effect.succeed(false);
          if (!loaded) {
            budget.lastCompactedTokens = budget.usedTokens;
            this.observeCompaction(threadId, "failed");
            this.#release(agentId, threadId);
            this.#scheduleDrain(agentId);
            return Effect.succeed(false);
          }
          this.#armDeadline(agentId, threadId, client, runsInRequest ? this.#runTimeoutMs : this.#timeoutMs);
          return client
            .request(
              "thread/compact/start",
              runsInRequest ? { threadId, cwd: agent.workspacePath } : { threadId },
              decodeRecordResponse,
              runsInRequest ? this.#runTimeoutMs : undefined,
            )
            .pipe(Effect.as(true));
        }),
      )
      .pipe(toContextCompactionFailed)
      .pipe(
        Effect.tap((started) =>
          Effect.sync(() => {
            if (started && client.contextCompaction === "request" && budget.phase === "requested") {
              this.markCompacted(threadId);
              this.finish(agentId, threadId, "completed");
              this.#replayUsageWhileCompacting(threadId);
            }
          }),
        ),
        Effect.catch((failure) =>
          Effect.sync(() => {
            if (budget.phase === "running" || budget.phase === "stopping") return;
            const current = this.#compacting.get(threadId);
            if (current && current !== hold) return;
            budget.lastCompactedTokens = budget.usedTokens;
            this.#emitError("context_compaction_failed", failure.cause, agentId);
            if (budget.phase === "requested") this.#countFailure(threadId, agentId);
            this.observeCompaction(threadId, "failed");
            this.#release(agentId, threadId);
            this.#scheduleDrain(agentId);
          }),
        ),
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            this.observeCompaction(threadId, "failed");
            this.#release(agentId, threadId);
            this.#scheduleDrain(agentId);
          }),
        ),
      );
  });

  #replayUsageWhileCompacting(threadId: string): void {
    const usage = this.#usageWhileCompacting.get(threadId);
    this.#usageWhileCompacting.delete(threadId);
    if (!usage) return;
    this.observeUsage(
      threadId,
      usage.usedTokens,
      usage.windowTokens,
      usage.nativeManaged,
      usage.autoCompactAt,
      usage.estimated,
      usage.categories,
    );
  }

  claimTurn(agentId: string, threadId: string, turnId: string): boolean {
    const budget = this.#budgets.get(threadId);
    if (budget?.phase !== "requested" || this.#compacting.get(threadId)?.agentId !== agentId) return false;
    budget.phase = "running";
    budget.compactionTurnId = turnId;
    const client = this.#compacting.get(threadId)?.client;
    if (client) this.#armDeadline(agentId, threadId, client, this.#runTimeoutMs);
    return true;
  }

  isCompactionTurn(threadId: string, turnId: string): boolean {
    return this.#budgets.get(threadId)?.compactionTurnId === turnId;
  }

  providerRetried(agentId: string, threadId: string, turnId: string): boolean {
    if (!this.isCompactionTurn(threadId, turnId)) return false;
    const hold = this.#compacting.get(threadId);
    if (
      this.#budgets.get(threadId)?.phase !== "running" ||
      hold?.agentId !== agentId ||
      !hold.client ||
      this.#retriedThreads.has(threadId)
    )
      return true;
    this.#retriedThreads.add(threadId);
    const deadline = this.#deadlines.get(threadId);
    if (deadline === undefined || deadline - Date.now() > this.#retryTimeoutMs)
      this.#armDeadline(agentId, threadId, hold.client, this.#retryTimeoutMs);
    this.#emitError("context_compaction_retrying", sourceText("error.backend.contextCompactionRetrying"), agentId, {
      provider: hold.client.provider,
      turnId,
      severity: "warning",
    });
    return true;
  }

  markCompacted(threadId: string): void {
    const budget = this.#budgets.get(threadId);
    if (!budget) return;
    budget.pending = false;
    budget.lastCompactedTokens = budget.usedTokens;
    budget.awaitingUsage = true;
  }

  /**
   * The provider compacted the session by itself, outside a compaction that Marion asked for. A budget
   * compaction that waits for the next turn is no longer needed: the next usage report decides again.
   */
  nativeCompacted(threadId: string): void {
    const budget = this.#budgets.get(threadId);
    if (budget?.phase === "idle") budget.pending = false;
  }

  finish(agentId: string, threadId: string, status: string): void {
    const budget = this.#budgets.get(threadId);
    if (budget && status === "completed") {
      budget.failedCompactions = 0;
      budget.lastCompactedTokens ??= budget.usedTokens;
    }
    if (budget && status !== "completed") {
      budget.lastCompactedTokens = budget.usedTokens;
      if (budget.phase !== "stopping") {
        logger.warn("A compaction turn did not complete.", { status });
        this.#emitError("context_compaction_failed", sourceText("error.backend.contextCompactionFailed"), agentId);
        this.#countFailure(threadId, agentId);
      }
    }
    if (status === "completed") this.#completeAutomatic(threadId);
    this.observeCompaction(threadId, status === "completed" ? "completed" : "failed");
    this.#release(agentId, threadId);
    this.#scheduleDrain(agentId);
  }

  #completeAutomatic(threadId: string): void {
    const chat = this.#automaticReservations.get(threadId);
    if (chat === undefined) return;
    this.#automaticReservations.delete(threadId);
    this.#automaticCompactions.complete(chat);
  }

  forgetThread(threadId: string): void {
    this.#budgets.delete(threadId);
    const displayed = this.#display.delete(threadId);
    this.#durations.delete(threadId);
    this.#awaitingPostCompaction.delete(threadId);
    this.#usageWhileCompacting.delete(threadId);
    this.#estimating.delete(threadId);
    this.#retriedThreads.delete(threadId);
    this.#compactionCounts.delete(threadId);
    this.#rotationWarnings.delete(threadId);
    this.#cacheExpiry.cancel(threadId);
    if (displayed) this.#emitChanged();
    this.#clearTimer(threadId);
  }

  endThread(threadId: string): void {
    const compaction = this.#compacting.get(threadId);
    this.#compacting.delete(threadId);
    this.#releaseAutomatic(threadId);
    this.forgetThread(threadId);
    this.#endRefusal(threadId);
    if (compaction) this.#scheduleDrain(compaction.agentId);
  }

  forgetAgent(agentId: string): void {
    this.#cacheExpiry.forgetAgent(agentId);
    for (const [threadId, compaction] of this.#compacting)
      if (compaction.agentId === agentId) {
        this.#compacting.delete(threadId);
        this.#releaseAutomatic(threadId);
      }
    for (const [threadId, hold] of this.#refusals) if (hold.agentId === agentId) this.#endRefusal(threadId, false);
  }

  holdForRefusal(agentId: string, threadId: string, client: AgentClient): void {
    this.#endRefusal(threadId, false);
    const timer = setTimeout(() => this.#endRefusal(threadId), this.#graceMs);
    timer.unref?.();
    this.#refusals.set(threadId, { agentId, client, timer });
  }

  threadTurnEnded(threadId: string): void {
    this.#endRefusal(threadId);
  }

  clientEnded(client: AgentClient): void {
    for (const [threadId, compaction] of this.#compacting) {
      if (compaction.client !== client) continue;
      this.observeCompaction(threadId, "failed");
      this.#release(compaction.agentId, threadId);
      this.#scheduleDrain(compaction.agentId);
    }
    for (const [threadId, hold] of this.#refusals) if (hold.client === client) this.#endRefusal(threadId);
  }

  dispose(): void {
    this.#cacheExpiry.dispose();
    this.#reasons.clear();
    if (this.#usageTimer) clearTimeout(this.#usageTimer);
    this.#usageTimer = null;
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
    this.#deadlines.clear();
    this.#retriedThreads.clear();
    this.#compacting.clear();
    this.#automaticReservations.clear();
    for (const hold of this.#refusals.values()) clearTimeout(hold.timer);
    this.#refusals.clear();
    this.#budgets.clear();
    this.#display.clear();
    this.#durations.clear();
    this.#awaitingPostCompaction.clear();
    this.#usageWhileCompacting.clear();
    this.#estimating.clear();
    this.#compactionCounts.clear();
    this.#rotationWarnings.clear();
  }

  #stop(agentId: string, threadId: string, client: AgentClient, turnId: string): void {
    const budget = this.#budgets.get(threadId);
    if (!budget) return;
    budget.phase = "stopping";
    const timer = setTimeout(() => this.#abandon(agentId, threadId), this.#graceMs);
    timer.unref?.();
    this.#timers.set(threadId, timer);
    Effect.runFork(
      client.request("turn/interrupt", { threadId, turnId }, decodeRecordResponse).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            const current = this.#budgets.get(threadId) === budget;
            if (current && budget.phase === "stopping" && budget.compactionTurnId === turnId) {
              this.#abandon(agentId, threadId);
            }
          }),
        ),
      ),
    );
  }

  readonly #rotate = Effect.fn("ContextCompaction.rotate")(function* (
    this: ContextCompaction,
    agentId: string,
    threadId: string,
    client: AgentClient,
  ) {
    const compaction = this.#display.get(threadId)?.compaction;
    const compactedTokens = this.#budgets.get(threadId)?.usedTokens ?? null;
    const next = yield* this.#rotateSession(agentId, client, threadId).pipe(
      Effect.catch((failure) =>
        Effect.sync(() => {
          this.#emitError("context_compaction_failed", failure.cause, agentId);
          this.#countFailure(threadId, agentId);
          return undefined;
        }),
      ),
    );
    if (next && compaction) {
      const { id, startedAt, expectedMs } = compaction;
      this.#display.set(next, {
        usage: null,
        compaction: { id, startedAt, status: "completed", ...(expectedMs === undefined ? {} : { expectedMs }) },
      });
    }
    if (next) this.#completeAutomatic(threadId);
    if (next)
      this.#budgets.set(next, {
        ...unknownBudget(),
        lastCompactedTokens: compactedTokens,
        ineffectiveCompactions: this.#budgets.get(threadId)?.ineffectiveCompactions ?? 0,
        awaitingUsage: true,
      });
    const budget = this.#budgets.get(threadId);
    if (budget) {
      budget.lastCompactedTokens = budget.usedTokens;
      this.observeCompaction(threadId, "failed");
    }
    this.#release(agentId, threadId);
    this.#emitChanged();
    this.#scheduleDrain(agentId);
  });

  #armDeadline(agentId: string, threadId: string, client: AgentClient, ms: number): void {
    this.#clearTimer(threadId);
    const timer = setTimeout(() => {
      this.#emitError("context_compaction_timeout", sourceText("error.backend.contextCompactionTimedOut"), agentId);
      this.#countFailure(threadId, agentId);
      const budget = this.#budgets.get(threadId);
      if (budget) budget.lastCompactedTokens = budget.usedTokens;
      const turnId = budget?.compactionTurnId;
      if (budget?.phase === "running" && turnId) this.#stop(agentId, threadId, client, turnId);
      else this.#abandon(agentId, threadId);
    }, ms);
    timer.unref?.();
    this.#timers.set(threadId, timer);
    this.#deadlines.set(threadId, Date.now() + ms);
  }

  #abandon(agentId: string, threadId: string): void {
    this.observeCompaction(threadId, "failed");
    this.#release(agentId, threadId);
    this.#scheduleDrain(agentId);
  }

  #endRefusal(threadId: string, drain = true): void {
    const hold = this.#refusals.get(threadId);
    if (!hold) return;
    clearTimeout(hold.timer);
    this.#refusals.delete(threadId);
    if (drain) this.#scheduleDrain(hold.agentId);
  }

  #release(agentId: string, threadId: string): void {
    this.#clearTimer(threadId);
    this.#retriedThreads.delete(threadId);
    this.#reasons.delete(threadId);
    const budget = this.#budgets.get(threadId);
    if (budget) {
      budget.pending = false;
      budget.phase = "idle";
      budget.compactionTurnId = null;
    }
    if (this.#compacting.get(threadId)?.agentId === agentId) this.#compacting.delete(threadId);
    this.#releaseAutomatic(threadId);
  }

  #releaseAutomatic(threadId: string): void {
    const chat = this.#automaticReservations.get(threadId);
    if (chat === undefined) return;
    this.#automaticReservations.delete(threadId);
    this.#automaticCompactions.release(chat);
  }

  #clearTimer(threadId: string): void {
    const timer = this.#timers.get(threadId);
    if (timer) clearTimeout(timer);
    this.#timers.delete(threadId);
    this.#deadlines.delete(threadId);
  }
}

class ContextCompactionFailed extends Schema.TaggedError<ContextCompactionFailed>()("ContextCompactionFailed", {
  cause: Schema.Defect(),
}) {}

const { rewrap: toContextCompactionFailed } = causeHelpers(ContextCompactionFailed);
