import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  type AccountUsage,
  type AgentEvent,
  type AgentRuntimeSnapshot,
  usageModelWindow,
  usageQuotaForModel,
} from "@marion/contracts/ipc";
import { Effect, Exit, Schema, Scope } from "effect";
import type { AgentProvider } from "../agent-client";
import type { AgentStore } from "../agent-store";
import { causeHelpers } from "../effect-boundary";
import { agentProviderAccount as accountOf, providerForAgent } from "./thread-items";
import type { UsageLimitCheckpoints } from "./usage-limit-checkpoints";

export const USAGE_LIMIT_METHOD = "marion/usageLimit";

const USAGE_LIMIT_RECHECK_MS = 15 * 60_000;

const RESET_GRACE_MS = 30_000;

const PROVIDER_FAILURE_HOLD_MS = 10 * 60_000;

const REFUSED_CREDENTIAL_HOLD_MAX_MS = 60 * 60_000;

const MAX_TIMER_MS = 2_147_483_647;

const RETURN_READ_TIMEOUT_MS = 10_000;

export interface UsageLimitHooks {
  emit(event: AgentEvent): void;
  emitRuntimeSnapshot(): void;
  scheduleDrain(agentId: string): void;
  readUsage(
    provider: AgentProvider,
    model: string,
    accountId: string | null,
  ): Effect.Effect<AccountUsage | null, UsageReadFailed>;
  held(agentIds: readonly string[]): Effect.Effect<void>;
  released(limit: UsageLimitKey): Effect.Effect<void>;
}

export interface UsageLimitGateOptions {
  store: Pick<AgentStore, "list">;
  hooks: UsageLimitHooks;
  checkpoints: UsageLimitCheckpoints;
}

export interface UsageLimitKey {
  provider: AgentProvider;
  accountId: string | null;
  model: string;
}

interface ProviderFailure extends UsageLimitKey {
  endsAt: number;
  spent: boolean;
  refused: boolean;
  notOffered: boolean;
  timer: ReturnType<typeof setTimeout>;
}

interface Refusal {
  count: number;
  endsAt: number;
}

interface UsageLimit extends UsageLimitKey {
  resetsAt: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

interface ReturnHold {
  state: "checking" | "unknown" | "spent";
  timer: ReturnType<typeof setTimeout> | null;
}

export class UsageLimitGate {
  readonly #store: Pick<AgentStore, "list">;
  readonly #hooks: UsageLimitHooks;
  readonly #checkpoints: UsageLimitCheckpoints;
  readonly #limits = new Map<string, UsageLimit>();
  #scope = Scope.makeUnsafe();
  readonly #announced = new Set<AgentProvider>();
  readonly #failures = new Map<string, ProviderFailure>();
  readonly #refusals = new Map<string, Refusal>();
  readonly #tries = new Map<string, string>();
  readonly #seen = new Set<string>();
  readonly #returnHolds = new Map<string, ReturnHold>();

  constructor(options: UsageLimitGateOptions) {
    this.#store = options.store;
    this.#hooks = options.hooks;
    this.#checkpoints = options.checkpoints;
  }

  readonly restore = Effect.fn("UsageLimitGate.restore")(function* (
    this: UsageLimitGate,
    hasWaitingWork: (agentId: string) => boolean,
  ) {
    const checkpoints = yield* this.#checkpoints.load();
    const waiting = this.#store.list().filter(({ id }) => hasWaitingWork(id));
    if (
      !waiting.some((agent) =>
        checkpoints.some(
          (limit) =>
            limit.provider === providerForAgent(agent) &&
            limit.accountId === accountOf(agent) &&
            limit.model === agent.model,
        ),
      )
    )
      return;
    for (const saved of checkpoints) {
      const key = limitKey(saved.provider, saved.accountId, saved.model);
      const limit = { ...saved, timer: null };
      this.#limits.set(key, limit);
      this.#arm(key, limit);
    }
  }).bind(this);

  #saveCheckpoints(): Effect.Effect<void> {
    return this.#checkpoints.save(() =>
      [...this.#limits.values()].map(({ provider, accountId, model, resetsAt }) => ({
        provider,
        accountId,
        model,
        resetsAt,
      })),
    );
  }

  mayDrain(agentId: string): boolean {
    const agent = this.#agent(agentId);
    return !agent || !this.#limits.has(limitKey(providerForAgent(agent), accountOf(agent), agent.model));
  }

  retry(agentId: string): void {
    const agent = this.#agent(agentId);
    if (!agent) return;
    const key = limitKey(providerForAgent(agent), accountOf(agent), agent.model);
    if (this.#limits.has(key)) this.#tries.set(agentId, key);
  }

  chosen(agentId: string, limit: UsageLimitKey): void {
    const key = limitKey(limit.provider, limit.accountId, limit.model);
    if (this.#failures.has(key) && !this.#limits.has(key)) this.#tries.set(agentId, key);
  }

  passesOver(agentId: string): boolean {
    const agent = this.#agent(agentId);
    if (!agent) return false;
    const key = limitKey(providerForAgent(agent), accountOf(agent), agent.model);
    return this.#failures.has(key) && this.#tries.get(agentId) !== key;
  }

  mayTry(agentId: string): boolean {
    const agent = this.#agent(agentId);
    return (
      agent !== undefined &&
      this.#tries.get(agentId) === limitKey(providerForAgent(agent), accountOf(agent), agent.model)
    );
  }

  tryStarted(agentId: string): void {
    const agent = this.#agent(agentId);
    if (!agent || this.#tries.get(agentId) === limitKey(providerForAgent(agent), accountOf(agent), agent.model))
      this.#tries.delete(agentId);
  }

  isLimited(limit: UsageLimitKey): boolean {
    const key = limitKey(limit.provider, limit.accountId, limit.model);
    return this.#limits.has(key) || this.#returnHolds.get(key)?.state === "spent";
  }

  resetsAt(limit: UsageLimitKey): number | null {
    return this.#limits.get(limitKey(limit.provider, limit.accountId, limit.model))?.resetsAt ?? null;
  }

  returnPending(limit: UsageLimitKey): boolean {
    return this.#returnHolds.get(limitKey(limit.provider, limit.accountId, limit.model))?.state === "checking";
  }

  returnConfirmed(limit: UsageLimitKey): boolean {
    const key = limitKey(limit.provider, limit.accountId, limit.model);
    if (this.#seen.has(key)) return true;
    if (!this.#returnHolds.has(key)) {
      const hold: ReturnHold = { state: "checking", timer: null };
      this.#returnHolds.set(key, hold);
      this.#readReturn(key, limit, hold);
    }
    return false;
  }

  failureKey(agentId: string, model: string | null = null): string | null {
    const agent = this.#agent(agentId);
    return agent ? limitKey(providerForAgent(agent), accountOf(agent), model ?? agent.model) : null;
  }

  isFailed(limit: UsageLimitKey): boolean {
    return this.#failures.has(limitKey(limit.provider, limit.accountId, limit.model));
  }

  isSpent(limit: UsageLimitKey): boolean {
    return this.#failures.get(limitKey(limit.provider, limit.accountId, limit.model))?.spent === true;
  }

  backupWaitEnd(backups: readonly UsageLimitKey[]): number | null {
    const now = Date.now();
    const ends = backups.flatMap((limit) => {
      const key = limitKey(limit.provider, limit.accountId, limit.model);
      const reached = this.#limits.get(key);
      const failure = this.#failures.get(key);
      if (!reached && !failure) return [];
      const endsAt = Math.max(
        failure?.endsAt ?? 0,
        reached ? (reached.resetsAt ?? Number.POSITIVE_INFINITY) * 1_000 : 0,
      );
      return endsAt > now ? [endsAt] : [];
    });
    return ends.length > 0 ? Math.ceil(Math.min(now + PROVIDER_FAILURE_HOLD_MS, ...ends) / 1_000) : null;
  }

  failed(
    agentId: string,
    model: string | null = null,
    resetDelayMs: number | null = null,
    spent = false,
    refused = false,
    notOffered = false,
  ): void {
    const agent = this.#agent(agentId);
    if (!agent) return;
    const provider = providerForAgent(agent);
    const accountId = accountOf(agent);
    const turnModel = model ?? agent.model;
    const key = limitKey(provider, accountId, turnModel);
    const dropped = this.#forgetReturnHold(key);
    if (this.#tries.get(agentId) === key) this.#tries.delete(agentId);
    const previous = this.#failures.get(key);
    if (previous) clearTimeout(previous.timer);
    const hold = Math.max(
      refused
        ? this.#refusedHold(key, previous?.refused === true && previous.endsAt > Date.now())
        : PROVIDER_FAILURE_HOLD_MS,
      (resetDelayMs ?? 0) + RESET_GRACE_MS,
    );
    const endsAt = notOffered ? Number.POSITIVE_INFINITY : Math.max(previous?.endsAt ?? 0, Date.now() + hold);
    this.#failures.set(key, {
      provider,
      accountId,
      model: turnModel,
      endsAt,
      spent: spent || previous?.spent === true,
      refused: refused || previous?.refused === true,
      notOffered: notOffered || previous?.notOffered === true,
      timer: this.#armFailure(key, endsAt),
    });
    if (dropped) this.#wakeReturning(provider, turnModel);
    this.#hooks.emitRuntimeSnapshot();
  }

  notOffered(agentId: string, model: string | null = null): void {
    this.failed(agentId, model, null, false, false, true);
  }

  #refusedHold(key: string, held: boolean): number {
    const now = Date.now();
    const last = this.#refusals.get(key);
    const count = !last || last.endsAt + REFUSED_CREDENTIAL_HOLD_MAX_MS < now ? 1 : held ? last.count : last.count + 1;
    const hold = Math.min(REFUSED_CREDENTIAL_HOLD_MAX_MS, PROVIDER_FAILURE_HOLD_MS * 2 ** (count - 1));
    this.#refusals.set(key, { count, endsAt: Math.max(last?.endsAt ?? 0, now + hold) });
    return hold;
  }

  #armFailure(key: string, endsAt: number): ReturnType<typeof setTimeout> {
    return setTimeout(
      () => {
        const failure = this.#failures.get(key);
        if (failure && failure.endsAt > Date.now()) failure.timer = this.#armFailure(key, failure.endsAt);
        else Effect.runFork(this.#releaseFailure(key).pipe(Effect.forkIn(this.#scope)));
      },
      Math.min(MAX_TIMER_MS, endsAt - Date.now()),
    );
  }

  limitedAgents(): NonNullable<AgentRuntimeSnapshot["usageLimits"]> {
    return this.#store.list().flatMap((agent) => {
      const limit = this.#limits.get(limitKey(providerForAgent(agent), accountOf(agent), agent.model));
      return limit ? [{ agentId: agent.id, resetsAt: limit.resetsAt }] : [];
    });
  }

  limitedModels(): NonNullable<AgentRuntimeSnapshot["usageLimitedModels"]> {
    return [...this.#limits.values()].slice(0, INPUT_LIMITS.agents).map((limit) => ({
      provider: limit.provider,
      model: limit.model,
      ...(limit.accountId ? { providerAccountId: limit.accountId } : {}),
    }));
  }

  failedModels(): NonNullable<AgentRuntimeSnapshot["failedModels"]> {
    return [...this.#failures.values()].slice(0, INPUT_LIMITS.agents).map((failure) => ({
      provider: failure.provider,
      model: failure.model,
      ...(failure.accountId ? { providerAccountId: failure.accountId } : {}),
    }));
  }

  readonly reached = Effect.fn("UsageLimitGate.reached")(function* (
    this: UsageLimitGate,
    agentId: string,
    resetsAt: number | null,
    model: string | null = null,
  ) {
    const agent = this.#agent(agentId);
    if (!agent) return;
    const provider = providerForAgent(agent);
    const turnModel = model ?? agent.model;
    const accountId = accountOf(agent);
    const key = limitKey(provider, accountId, turnModel);
    const dropped = this.#forgetReturnHold(key);
    const limit = this.#limits.get(key) ?? {
      provider,
      accountId,
      model: turnModel,
      resetsAt: null,
      timer: null,
    };
    const future = (value: number | null) => (value !== null && value * 1_000 > Date.now() ? value : null);
    const named = future(resetsAt);
    limit.resetsAt = named ?? future(limit.resetsAt);
    this.#limits.set(key, limit);
    this.#arm(key, limit);
    yield* this.#saveCheckpoints();
    if (dropped) this.#wakeReturning(provider, turnModel);
    yield* this.#hooks.held(this.#heldAgents(limit).map((held) => held.id));
    this.#hooks.emitRuntimeSnapshot();
    if (limit.resetsAt !== null) {
      this.#announce(agentId, limit);
      return;
    }
    yield* this.#readReset(key, limit).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (this.#limits.get(key) === limit) this.#announce(agentId, limit);
        }),
      ),
      Effect.forkIn(this.#scope),
    );
  }).bind(this);

  readonly completed = Effect.fn("UsageLimitGate.completed")(function* (
    this: UsageLimitGate,
    agentId: string,
    model: string | null = null,
  ) {
    const agent = this.#agent(agentId);
    if (!agent) return;
    const provider = providerForAgent(agent);
    const key = limitKey(provider, accountOf(agent), model ?? agent.model);
    this.#refusals.delete(key);
    if (this.#forgetReturnHold(key))
      yield* this.#hooks.released({ provider, accountId: accountOf(agent), model: model ?? agent.model });
    if (this.#limits.has(key)) yield* this.#release(key);
    if (this.#failures.has(key)) yield* this.#releaseFailure(key);
    if (![...this.#limits.values()].some((limit) => limit.provider === provider)) this.#announced.delete(provider);
  }).bind(this);

  readonly accountReset = Effect.fn("UsageLimitGate.accountReset")(function* (
    this: UsageLimitGate,
    provider: AgentProvider,
    accountId: string | null,
  ) {
    const account = limitKey(provider, accountId, "");
    for (const key of [...this.#returnHolds.keys()])
      if (key.startsWith(account) && this.#forgetReturnHold(key))
        yield* this.#hooks.released({ provider, accountId, model: key.slice(account.length) });
    for (const [key, limit] of [...this.#limits])
      if (limit.provider === provider && limit.accountId === accountId) yield* this.#release(key, true);
  }).bind(this);

  readonly credentialChanged = Effect.fn("UsageLimitGate.credentialChanged")(function* (
    this: UsageLimitGate,
    provider: AgentProvider,
    accountId: string | null,
  ) {
    const account = limitKey(provider, accountId, "");
    for (const key of [...this.#refusals.keys()]) if (key.startsWith(account)) this.#refusals.delete(key);
    for (const [key, failure] of [...this.#failures])
      if ((failure.refused || failure.notOffered) && key.startsWith(account)) yield* this.#releaseFailure(key);
  }).bind(this);

  readonly dispose = Effect.fn("UsageLimitGate.dispose")(function* (this: UsageLimitGate) {
    for (const limit of this.#limits.values()) if (limit.timer) clearTimeout(limit.timer);
    this.#limits.clear();
    for (const failure of this.#failures.values()) clearTimeout(failure.timer);
    this.#failures.clear();
    this.#refusals.clear();
    this.#tries.clear();
    for (const hold of this.#returnHolds.values()) if (hold.timer) clearTimeout(hold.timer);
    this.#returnHolds.clear();
    this.#seen.clear();
    this.#announced.clear();
    yield* Scope.close(this.#scope, Exit.void);
    this.#scope = Scope.makeUnsafe();
  }).bind(this);

  #agent(agentId: string) {
    return this.#store.list().find((candidate) => candidate.id === agentId);
  }

  #announce(agentId: string, limit: UsageLimit): void {
    if (this.#announced.has(limit.provider)) return;
    this.#announced.add(limit.provider);
    this.#hooks.emit({
      type: "usage-limit-reached",
      agentId,
      provider: limit.provider,
      resetsAt: limit.resetsAt,
      agentCount: this.#heldAgents(limit).length,
    });
  }

  #arm(key: string, limit: UsageLimit): void {
    if (limit.timer) clearTimeout(limit.timer);
    const untilReset =
      limit.resetsAt === null ? USAGE_LIMIT_RECHECK_MS : limit.resetsAt * 1_000 - Date.now() + RESET_GRACE_MS;
    limit.timer = setTimeout(
      () => Effect.runFork(this.#fire(key, limit).pipe(Effect.forkIn(this.#scope))),
      Math.max(0, Math.min(untilReset, MAX_TIMER_MS)),
    );
  }

  readonly #fire = Effect.fn("UsageLimitGate.fire")(function* (this: UsageLimitGate, key: string, limit: UsageLimit) {
    if (this.#limits.get(key) !== limit) return;
    limit.timer = null;
    if (limit.resetsAt !== null && limit.resetsAt * 1_000 + RESET_GRACE_MS > Date.now()) {
      this.#arm(key, limit);
      return;
    }
    limit.resetsAt = null;
    const resetsAt = yield* this.#readReset(key, limit);
    if (this.#limits.get(key) !== limit || limit.timer !== null || typeof resetsAt === "number") return;
    if (resetsAt === null) yield* this.#release(key, true);
    else this.#arm(key, limit);
  });

  readonly #readReset = Effect.fn("UsageLimitGate.readReset")(function* (
    this: UsageLimitGate,
    key: string,
    limit: UsageLimit,
  ) {
    const usage = yield* this.#hooks.readUsage(limit.provider, limit.model, limit.accountId).pipe(
      Effect.timeoutOrElse({ duration: RETURN_READ_TIMEOUT_MS, orElse: () => Effect.succeed(null) }),
      Effect.catch(() => Effect.succeed(null)),
    );
    if (this.#limits.get(key) !== limit) return null;
    if (limit.resetsAt !== null) return limit.resetsAt;
    const resetsAt = verifiedQuotaReset(usage, limit.model);
    if (typeof resetsAt !== "number") return resetsAt;
    limit.resetsAt = resetsAt;
    this.#arm(key, limit);
    yield* this.#saveCheckpoints();
    this.#hooks.emitRuntimeSnapshot();
    return resetsAt;
  });

  readonly #release = Effect.fn("UsageLimitGate.release")(function* (this: UsageLimitGate, key: string, reset = false) {
    const limit = this.#limits.get(key);
    if (!limit) return;
    if (limit.timer) clearTimeout(limit.timer);
    this.#limits.delete(key);
    yield* this.#saveCheckpoints();
    for (const [agentId, tryKey] of this.#tries) if (tryKey === key) this.#tries.delete(agentId);
    if (reset && ![...this.#limits.values()].some((other) => other.provider === limit.provider))
      this.#announced.delete(limit.provider);
    this.#hooks.emitRuntimeSnapshot();
    for (const agent of this.#heldAgents(limit)) this.#hooks.scheduleDrain(agent.id);
    yield* this.#hooks.released({ provider: limit.provider, accountId: limit.accountId, model: limit.model });
  });

  readonly #releaseFailure = Effect.fn("UsageLimitGate.releaseFailure")(function* (this: UsageLimitGate, key: string) {
    const failure = this.#failures.get(key);
    if (!failure) return;
    clearTimeout(failure.timer);
    this.#failures.delete(key);
    if (!this.#limits.has(key))
      for (const [agentId, tryKey] of this.#tries) if (tryKey === key) this.#tries.delete(agentId);
    this.#hooks.emitRuntimeSnapshot();
    yield* this.#hooks.released({ provider: failure.provider, accountId: failure.accountId, model: failure.model });
  });

  #readReturn(key: string, limit: UsageLimitKey, hold: ReturnHold): void {
    Effect.runFork(this.#confirmReturn(key, limit, hold).pipe(Effect.forkIn(this.#scope)));
  }

  readonly #confirmReturn = Effect.fn("UsageLimitGate.confirmReturn")(function* (
    this: UsageLimitGate,
    key: string,
    limit: UsageLimitKey,
    hold: ReturnHold,
  ) {
    hold.timer = null;
    const usage = yield* this.#hooks.readUsage(limit.provider, limit.model, limit.accountId).pipe(
      Effect.timeoutOrElse({ duration: RETURN_READ_TIMEOUT_MS, orElse: () => Effect.succeed(null) }),
      Effect.catch(() => Effect.succeed(null)),
    );
    if (this.#returnHolds.get(key) !== hold) return;
    const resetsAt = verifiedQuotaReset(usage, limit.model);
    if (resetsAt !== null && !(resetsAt === undefined && hold.state === "unknown")) {
      const waited = hold.state === "checking";
      hold.state = resetsAt === undefined ? "unknown" : "spent";
      const delay = resetsAt === undefined ? USAGE_LIMIT_RECHECK_MS : resetsAt * 1_000 - Date.now() + RESET_GRACE_MS;
      hold.timer = setTimeout(() => this.#readReturn(key, limit, hold), Math.max(0, Math.min(delay, MAX_TIMER_MS)));
      if (waited) this.#wakeReturning(limit.provider, limit.model);
      return;
    }
    this.#forgetReturnHold(key);
    yield* this.#hooks.released({ provider: limit.provider, accountId: limit.accountId, model: limit.model });
  });

  #forgetReturnHold(key: string): boolean {
    this.#seen.add(key);
    const hold = this.#returnHolds.get(key);
    if (!hold) return false;
    if (hold.timer) clearTimeout(hold.timer);
    this.#returnHolds.delete(key);
    return true;
  }

  #wakeReturning(provider: AgentProvider, model: string): void {
    for (const agent of this.#store.list()) {
      const returnTo = agent.usageLimitReturn;
      if (returnTo?.provider === provider && returnTo.model === model) this.#hooks.scheduleDrain(agent.id);
    }
  }

  #heldAgents(limit: UsageLimit) {
    return this.#store
      .list()
      .filter(
        (agent) =>
          providerForAgent(agent) === limit.provider &&
          accountOf(agent) === limit.accountId &&
          agent.model === limit.model,
      );
  }
}

function limitKey(provider: AgentProvider, accountId: string | null, model: string): string {
  return `${provider}\u0000${accountId ?? ""}\u0000${model}`;
}

function verifiedQuotaReset(usage: AccountUsage | null, model: string): number | null | undefined {
  if (!usage?.limits.length) return undefined;
  let unknown = false;
  let latest: number | null = null;
  const now = Date.now() / 1_000;
  for (const limit of usage.limits) {
    const own = usageModelWindow(limit, model);
    const relevant = [
      limit,
      ...(own ? [{ primary: null, secondary: own }] : []),
      ...(limit.groups ?? []).filter(
        (group) => group.models.length === 0 || usageQuotaForModel({ ...limit, groups: [group] }, model),
      ),
    ];
    if (limit.readFailed) {
      unknown = true;
      continue;
    }
    for (const entry of relevant) {
      const windows = [entry.primary, entry.secondary, "tertiary" in entry ? entry.tertiary : undefined];
      if (windows.every((window) => !window)) unknown = true;
      for (const window of windows) {
        if (!window) continue;
        if (window.resetsAt === 0) {
          unknown = true;
          continue;
        }
        if (window.usedPercent < 100) continue;
        if (window.resetsAt === null || window.resetsAt <= now) unknown = true;
        else latest = Math.max(latest ?? window.resetsAt, window.resetsAt);
      }
    }
  }
  return latest ?? (unknown ? undefined : null);
}

export class UsageReadFailed extends Schema.TaggedError<UsageReadFailed>()("UsageReadFailed", {
  cause: Schema.Defect(),
}) {}

export const { rewrap: toUsageReadFailed } = causeHelpers(UsageReadFailed);
