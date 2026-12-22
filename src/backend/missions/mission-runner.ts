import { randomUUID } from "node:crypto";
import {
  type AccountUsage,
  type AgentEvent,
  type AgentProviderId,
  type CreateMissionInput,
  MISSION_LIMITS,
  type Mission,
  type MissionActionInput,
  type MissionAlert,
  type MissionCriterion,
  type MissionEndedState,
  type MissionEnding,
  type MissionMessageMark,
  missionEnded,
  openMissionCriteria,
  type QueueDeliveryStatus,
  type UpdateMissionInput,
} from "@marion/contracts/ipc";
import { type SourceMessages, sourceText } from "@marion/i18n/source";
import { createMarionLogger } from "@marion/logging";
import { Effect, Schema, Semaphore } from "effect";
import { transientFailure } from "../transient-failure";
import { type SleepSafeClock, WakeClock } from "../wake-clock";
import { missionToolSummary, missionTurnPrompt } from "./mission-prompts";
import {
  MISSION_REPORT_START_LIMIT_MS,
  type MissionStep,
  missionFailureKind,
  missionSendRetryMs,
  missionStepAfterFailure,
  missionStepAfterTurn,
  missionTimeUsed,
  nextPlanSpent,
  type PlanBaseline,
  type PlanReading,
  readPlanWindow,
} from "./mission-rules";
import { emptyMissionRuntime, type MissionStore, type MissionTurnKind, type StoredMission } from "./mission-store";

const logger = createMarionLogger("missions");

type MissionErrorKey = Extract<keyof SourceMessages, `error.mission.${string}`>;

export class MissionOperationFailed extends Schema.TaggedError<MissionOperationFailed>()("MissionOperationFailed", {
  cause: Schema.Defect(),
}) {}

function refused(
  key: Exclude<MissionErrorKey, "error.mission.sendFailed" | "error.mission.turnFailed">,
): MissionOperationFailed {
  return new MissionOperationFailed({ cause: new Error(sourceText(key)) });
}

const ACTIVE_STATES: ReadonlySet<Mission["state"]> = new Set(["running", "paused", "blocked"]);
const USAGE_CLOCK_SLACK_MS = 60_000;
const BUSY_STATUSES: ReadonlySet<QueueDeliveryStatus> = new Set(["queued", "starting", "running"]);

export interface MissionDeliveryState {
  status: QueueDeliveryStatus;
  turnIds: readonly string[];
  currentTurnId: string | null;
  error?: string | null;
}

export interface MissionRunnerHooks {
  send(
    agentId: string,
    text: string,
    idempotencyKey: string,
    mark: MissionMessageMark,
  ): Effect.Effect<string, MissionOperationFailed>;
  delivery(deliveryId: string): MissionDeliveryState | null;
  withdraw(agentId: string, deliveryId: string): Effect.Effect<void, MissionOperationFailed>;
  expireRequests(): void;
  turnTokens(agentId: string, turnId: string, since: string): number;
  agentPlan(agentId: string): { provider: AgentProviderId; accountId?: string | undefined } | null;
  agentExists(agentId: string): boolean;
  agentThreadId(agentId: string): string | null;
  emit(event: AgentEvent): void;
  emitError(code: string, error: unknown, agentId?: string): void;
  run(effect: Effect.Effect<void>): void;
}

export interface MissionRunnerOptions {
  store: MissionStore;
  hooks: MissionRunnerHooks;
  clock?: SleepSafeClock | undefined;
}

function withDeliveryTurns(turnIds: readonly string[], delivery: MissionDeliveryState | null): string[] {
  return [
    ...new Set([
      ...turnIds,
      ...(delivery?.turnIds ?? []),
      ...(delivery?.currentTurnId ? [delivery.currentTurnId] : []),
    ]),
  ];
}

export class MissionRunner {
  readonly #store: MissionStore;
  readonly #hooks: MissionRunnerHooks;
  readonly #clock: SleepSafeClock;
  readonly #timers = new Map<string, () => void>();
  readonly #locks = new Map<string, { lock: Semaphore.Semaphore; users: number }>();
  readonly #settling = new Set<string>();
  readonly #sending = new Set<string>();
  readonly #withdrawing = new Set<string>();
  #disposed = false;
  #usage: AccountUsage | null = null;
  #marks: Map<string, MissionMessageMark> | null = null;

  constructor(options: MissionRunnerOptions) {
    this.#store = options.store;
    this.#hooks = options.hooks;
    this.#clock = options.clock ?? new WakeClock();
  }

  #exclusive<A, E>(missionId: string, effect: Effect.Effect<A, E>): Effect.Effect<A, E> {
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        const entry = this.#locks.get(missionId) ?? { lock: Semaphore.makeUnsafe(1), users: 0 };
        entry.users++;
        this.#locks.set(missionId, entry);
        return entry;
      }),
      ({ lock }) => lock.withPermit(effect),
      (entry) =>
        Effect.sync(() => {
          if (--entry.users === 0) this.#locks.delete(missionId);
        }),
    );
  }

  #running(
    missionId: string,
    step: (stored: StoredMission) => Effect.Effect<void, MissionOperationFailed>,
  ): Effect.Effect<void> {
    return this.#exclusive(
      missionId,
      Effect.suspend(() => {
        if (this.#disposed) return Effect.void;
        const stored = this.#store.get(missionId);
        if (stored?.mission.state !== "running") return Effect.void;
        return step(stored).pipe(
          Effect.catch((failure) => Effect.sync(() => this.#reportFailure(stored.mission, failure))),
        );
      }),
    );
  }

  list(agentId: string): Mission[] {
    return this.#store.list(agentId).map(({ mission }) => mission);
  }

  hasRunning(): boolean {
    return this.#store
      .list()
      .some(({ mission }) => mission.state === "running" && this.#hooks.agentExists(mission.agentId));
  }

  runningAgentIds(): string[] {
    const ids = new Set<string>();
    for (const { mission } of this.#store.list())
      if (mission.state === "running" && this.#hooks.agentExists(mission.agentId)) ids.add(mission.agentId);
    return [...ids];
  }

  ownsDelivery(deliveryId: string): boolean {
    return this.#store
      .list()
      .some(({ mission, runtime }) => mission.state === "running" && runtime.deliveryId === deliveryId);
  }

  messageMark(deliveryId: string): MissionMessageMark | null {
    return this.#messageMarks().get(deliveryId) ?? null;
  }

  readonly recordMessage = Effect.fn("MissionRunner.recordMessage")(function* (
    this: MissionRunner,
    mark: MissionMessageMark,
    deliveryId: string,
  ) {
    const stored = this.#store.get(mark.missionId);
    if (!stored) return yield* refused("error.mission.notFound");
    if (stored.runtime.messages.some((message) => message.deliveryId === deliveryId)) return;
    yield* this.#save({
      ...stored,
      runtime: { ...stored.runtime, messages: [...stored.runtime.messages, { deliveryId, kind: mark.kind }] },
    });
  });

  #messageMarks(): Map<string, MissionMessageMark> {
    if (this.#marks) return this.#marks;
    const marks = new Map<string, MissionMessageMark>();
    for (const stored of this.#store.list()) this.#indexMarks(marks, stored);
    this.#marks = marks;
    return marks;
  }

  #indexMarks(marks: Map<string, MissionMessageMark>, stored: StoredMission): void {
    for (const message of stored.runtime.messages)
      marks.set(message.deliveryId, { missionId: stored.mission.id, kind: message.kind });
  }

  ownsTurn(agentId: string, turnId: string): boolean {
    return this.#store.list(agentId).some(({ mission, runtime }) => {
      if (!ACTIVE_STATES.has(mission.state) || runtime.deliveryId === null) return false;
      const delivery = this.#hooks.delivery(runtime.deliveryId);
      return delivery !== null && (delivery.currentTurnId === turnId || delivery.turnIds.includes(turnId));
    });
  }

  holdsRequests(agentId: string, turnId: string): boolean {
    return this.ownsTurn(agentId, turnId) && !this.requestsClosed(agentId, turnId);
  }

  requestsClosed(agentId: string, turnId: string): boolean {
    const now = this.#clock.now();
    return this.#store.list(agentId).some(({ mission, runtime }) => {
      if (!ACTIVE_STATES.has(mission.state) || !missionTimeUsed(mission, now)) return false;
      const delivery = runtime.deliveryId === null ? null : this.#hooks.delivery(runtime.deliveryId);
      return withDeliveryTurns(runtime.turnIds, delivery).includes(turnId);
    });
  }

  retriesTurn(deliveryId: string): boolean {
    const now = this.#clock.now();
    return this.#store
      .list()
      .some(
        ({ mission, runtime }) =>
          mission.state === "running" &&
          runtime.deliveryId === deliveryId &&
          runtime.stoppedDeliveryId !== deliveryId &&
          runtime.turnKind !== null &&
          runtime.turnKind !== "report" &&
          !missionTimeUsed(mission, now),
      );
  }

  noteOwnerStop(agentId: string, turnId: string): Effect.Effect<void> {
    return Effect.suspend(() => {
      const stored = this.#store.list(agentId).find(({ mission, runtime }) => {
        if (!ACTIVE_STATES.has(mission.state) || runtime.deliveryId === null) return false;
        return withDeliveryTurns([], this.#hooks.delivery(runtime.deliveryId)).includes(turnId);
      });
      if (!stored) return Effect.void;
      const { deliveryId } = stored.runtime;
      const missionId = stored.mission.id;
      return this.#exclusive(
        missionId,
        Effect.suspend(() => {
          const current = this.#store.get(missionId);
          if (!current || !ACTIVE_STATES.has(current.mission.state) || current.runtime.deliveryId !== deliveryId)
            return Effect.void;
          return this.#save({ ...current, runtime: { ...current.runtime, stoppedDeliveryId: deliveryId } }).pipe(
            Effect.catch((failure) =>
              Effect.sync(() => this.#hooks.emitError("mission_save_failed", failure.cause, agentId)),
            ),
          );
        }),
      );
    });
  }

  initialize(): void {
    this.#disposed = false;
    for (const stored of this.#store.list()) {
      if (stored.mission.state !== "running") {
        this.#armWait(stored);
        continue;
      }
      if (sendPending(stored)) {
        if (stored.runtime.sendAttempts > 0) this.#armWait(stored);
        else if (this.#workOverdue(stored) && !this.#lastMessageOpen(stored)) this.#startTurn(stored.mission.id);
        else this.#runSend(stored.mission.id);
        continue;
      }
      if (stored.runtime.deliveryId === null || stored.runtime.evaluatedDeliveryId === stored.runtime.deliveryId) {
        this.#armWait(stored);
        continue;
      }
      this.#armWait(stored);
      this.#settleMission(stored.mission.id);
    }
  }

  #workOverdue({ mission, runtime }: StoredMission): boolean {
    return runtime.turnKind !== "report" && missionTimeUsed(mission, this.#clock.now());
  }

  #lastMessageOpen({ runtime }: StoredMission): boolean {
    const last = runtime.messages.at(-1);
    if (!last || last.kind !== runtime.turnKind) return false;
    const status = this.#hooks.delivery(last.deliveryId)?.status;
    return status !== undefined && BUSY_STATUSES.has(status);
  }

  dispose(): void {
    this.#disposed = true;
    for (const cancel of this.#timers.values()) cancel();
    this.#timers.clear();
  }

  observe(event: AgentEvent): void {
    if (event.type === "usage-changed") this.#usage = event.usage;
    else if (event.type === "turn-completed") this.#settleAgent(event.agentId);
    else if (event.type === "queue-changed") this.#settleAgent(event.snapshot.agentId);
  }

  readonly create = Effect.fn("MissionRunner.create")(function* (
    this: MissionRunner,
    input: CreateMissionInput,
    proposedBy: Mission["proposedBy"] = "owner",
  ) {
    if (!this.#hooks.agentExists(input.agentId)) return yield* refused("error.mission.agentMissing");
    yield* this.#checkDeadline(input.deadline);
    const now = new Date(this.#clock.now()).toISOString();
    const mission: Mission = {
      id: `mission-${randomUUID()}`,
      agentId: input.agentId,
      objective: input.objective,
      criteria: input.criteria.map((text) => ({ id: criterionId(), text, evidence: null, closedAt: null })),
      deadline: new Date(Date.parse(input.deadline)).toISOString(),
      budget: input.budget,
      state: "draft",
      proposedBy,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      endedAt: null,
      spent: { tokens: 0, planPercent: 0 },
      turns: 0,
      turnsWithoutProgress: 0,
      nextTurnAt: null,
      ending: null,
      blockedReason: null,
      lastNote: null,
    };
    yield* this.#save({ mission, runtime: emptyMissionRuntime() });
    logger.info("A mission was made.", { missionId: mission.id, agentId: mission.agentId, proposedBy });
    return mission;
  });

  readonly update = (input: UpdateMissionInput) => this.#exclusive(input.missionId, this.#update(input));

  readonly #update = Effect.fn("MissionRunner.update")(function* (this: MissionRunner, input: UpdateMissionInput) {
    const stored = yield* this.#require(input.missionId);
    if (missionEnded(stored.mission.state)) return yield* refused("error.mission.ended");
    if (input.deadline !== undefined) yield* this.#checkDeadline(input.deadline);
    const previous = new Map(stored.mission.criteria.map((criterion) => [criterion.id, criterion]));
    const criteria: MissionCriterion[] | undefined = input.criteria?.map((item) => {
      const kept = item.id === undefined ? undefined : previous.get(item.id);
      if (kept && kept.text === item.text) return kept;
      return { id: kept?.id ?? criterionId(), text: item.text, evidence: null, closedAt: null };
    });
    const mission: Mission = {
      ...stored.mission,
      ...(input.objective === undefined ? {} : { objective: input.objective }),
      ...(criteria === undefined ? {} : { criteria }),
      ...(input.deadline === undefined ? {} : { deadline: new Date(Date.parse(input.deadline)).toISOString() }),
      ...(input.budget === undefined ? {} : { budget: input.budget }),
      updatedAt: this.#nowIso(),
    };
    const next = { mission, runtime: stored.runtime };
    yield* this.#save(next);
    this.#armWait(next);
    return mission;
  });

  readonly act = (input: MissionActionInput) => this.#exclusive(input.missionId, this.#act(input));

  readonly #act = Effect.fn("MissionRunner.act")(function* (this: MissionRunner, input: MissionActionInput) {
    const stored = yield* this.#require(input.missionId);
    const { mission } = stored;
    switch (input.action) {
      case "start": {
        if (mission.state !== "draft") return yield* refused("error.mission.cannotStart");
        if (this.#otherActive(mission)) return yield* refused("error.mission.alreadyActive");
        if (missionTimeUsed(mission, this.#clock.now())) return yield* refused("error.mission.deadlinePast");
        const started: StoredMission = {
          mission: {
            ...mission,
            state: "running",
            startedAt: this.#nowIso(),
            updatedAt: this.#nowIso(),
          },
          runtime: {
            ...stored.runtime,
            ...planRuntime(this.#planReading(mission.agentId)),
            usageSince: new Date(Date.now() - USAGE_CLOCK_SLACK_MS).toISOString(),
          },
        };
        yield* this.#beginTurn(started, "start");
        logger.info("A mission started.", { missionId: mission.id, agentId: mission.agentId });
        return (yield* this.#require(mission.id)).mission;
      }
      case "pause": {
        if (mission.state !== "running" && mission.state !== "blocked")
          return yield* refused("error.mission.cannotPause");
        const paused: Mission = { ...mission, state: "paused", nextTurnAt: null, updatedAt: this.#nowIso() };
        const held: StoredMission = { mission: paused, runtime: stored.runtime };
        yield* this.#save(held);
        this.#armWait(held);
        logger.info("A mission paused.", { missionId: mission.id });
        return paused;
      }
      case "resume": {
        if (mission.state !== "paused" && mission.state !== "blocked")
          return yield* refused("error.mission.cannotResume");
        const resumed: StoredMission = {
          mission: {
            ...mission,
            state: "running",
            blockedReason: null,
            turnsWithoutProgress: 0,
            updatedAt: this.#nowIso(),
          },
          runtime: { ...stored.runtime, sendAttempts: 0, failedTurns: 0 },
        };
        if (sendPending(resumed) && !this.#workOverdue(resumed)) {
          yield* this.#save(resumed);
          if (!this.#sending.has(mission.id)) yield* this.#send(resumed);
        } else if (this.#turnInFlight(resumed) || this.#reportToRead(resumed)) {
          yield* this.#save(resumed);
          this.#armWait(resumed);
          this.#settleMission(mission.id);
        } else yield* this.#beginTurn(resumed, "continue");
        logger.info("A mission resumed.", { missionId: mission.id });
        return (yield* this.#require(mission.id)).mission;
      }
      case "stop": {
        if (missionEnded(mission.state)) return yield* refused("error.mission.ended");
        this.#cancelTimer(mission.id);
        return yield* this.#end(stored, "stopped");
      }
    }
  });

  readonly answer = (missionId: string, answer: string) => this.#exclusive(missionId, this.#answer(missionId, answer));

  readonly #answer = Effect.fn("MissionRunner.answer")(function* (
    this: MissionRunner,
    missionId: string,
    answer: string,
  ) {
    const stored = yield* this.#require(missionId);
    if (stored.mission.state !== "blocked") return yield* refused("error.mission.cannotAnswer");
    const resumed: StoredMission = {
      mission: {
        ...stored.mission,
        state: "running",
        blockedReason: null,
        turnsWithoutProgress: 0,
        updatedAt: this.#nowIso(),
      },
      runtime: { ...stored.runtime, answer, failedTurns: 0 },
    };
    yield* this.#beginTurn(resumed, "answer");
    return (yield* this.#require(missionId)).mission;
  });

  readonly remove = (missionId: string) => this.#exclusive(missionId, this.#remove(missionId));

  readonly #remove = Effect.fn("MissionRunner.remove")(function* (this: MissionRunner, missionId: string) {
    const stored = yield* this.#require(missionId);
    if (ACTIVE_STATES.has(stored.mission.state)) return yield* refused("error.mission.cannotDelete");
    this.#cancelTimer(missionId);
    yield* Effect.try({
      try: () => this.#store.remove(missionId),
      catch: (cause) => {
        logger.error("Could not delete a mission.", { missionId, error: cause });
        return refused("error.mission.saveFailed");
      },
    });
    this.#changed(stored.mission.agentId);
  });

  #withActive<A, E>(
    agentId: string,
    operation: (stored: StoredMission) => Effect.Effect<A, E>,
    refusal = "You have no running mission.",
  ): Effect.Effect<A, E | MissionToolRefused> {
    return Effect.suspend<A, E | MissionToolRefused, never>(() => {
      const missionId = this.#activeMission(agentId)?.mission.id;
      if (!missionId) return Effect.fail(toolRefused(refusal));
      return this.#exclusive(
        missionId,
        Effect.suspend<A, E | MissionToolRefused, never>(() => {
          const stored = this.#store.get(missionId);
          if (stored?.mission.state !== "running") return Effect.fail(toolRefused(refusal));
          return operation(stored);
        }),
      );
    });
  }

  toolGet(agentId: string): string {
    const active = this.#activeMission(agentId);
    if (!active) return "You have no active mission.";
    return missionToolSummary(active.mission, this.#clock.now());
  }

  readonly toolCloseCriterion = (agentId: string, criterionId: string, evidence: string) =>
    this.#withActive(
      agentId,
      (stored) => this.#toolCloseCriterion(stored, criterionId, evidence),
      "You have no running mission. Only a running mission takes evidence.",
    );

  readonly #toolCloseCriterion = Effect.fn("MissionRunner.toolCloseCriterion")(function* (
    this: MissionRunner,
    stored: StoredMission,
    criterionId: string,
    evidence: string,
  ) {
    const criterion = stored.mission.criteria.find((item) => item.id === criterionId);
    if (!criterion) return yield* toolRefused(`The mission has no criterion ${criterionId}. Read it with mission_get.`);
    if (criterion.closedAt !== null) return `Criterion ${criterionId} is already closed.`;
    const now = this.#nowIso();
    const mission: Mission = {
      ...stored.mission,
      criteria: stored.mission.criteria.map((item) =>
        item.id === criterionId
          ? { ...item, evidence: evidence.slice(0, MISSION_LIMITS.evidence), closedAt: now }
          : item,
      ),
      updatedAt: now,
    };
    yield* this.#save({ mission, runtime: { ...stored.runtime, progressMarks: stored.runtime.progressMarks + 1 } });
    const open = openMissionCriteria(mission).length;
    logger.info("A mission criterion was closed.", { missionId: mission.id, criterionId, open });
    return open === 0
      ? `Criterion ${criterionId} is closed. All criteria are closed: give your final summary now.`
      : `Criterion ${criterionId} is closed. ${open} criteria are still open: continue.`;
  });

  readonly toolProgress = (agentId: string, note: string) =>
    this.#withActive(agentId, (stored) => this.#toolProgress(stored, note));

  readonly #toolProgress = Effect.fn("MissionRunner.toolProgress")(function* (
    this: MissionRunner,
    stored: StoredMission,
    note: string,
  ) {
    const text = note.slice(0, MISSION_LIMITS.note);
    const same = stored.mission.lastNote === text;
    const mission: Mission = { ...stored.mission, lastNote: text, updatedAt: this.#nowIso() };
    yield* this.#save({
      mission,
      runtime: { ...stored.runtime, progressMarks: stored.runtime.progressMarks + (same ? 0 : 1) },
    });
    return same
      ? "This note is the same as the last one, so it does not count as progress."
      : "Progress recorded. Continue the work.";
  });

  readonly toolBlock = (agentId: string, reason: string) =>
    this.#withActive(agentId, (stored) => this.#toolBlock(stored, reason));

  readonly #toolBlock = Effect.fn("MissionRunner.toolBlock")(function* (
    this: MissionRunner,
    stored: StoredMission,
    reason: string,
  ) {
    if (missionTimeUsed(stored.mission, this.#clock.now()))
      return yield* toolRefused(
        "The mission deadline has passed, so the mission cannot be blocked now. Write what is open in your answer and end your turn.",
      );
    yield* this.#block(stored, reason.slice(0, MISSION_LIMITS.reason));
    return "The mission is blocked. The owner gets an urgent card and a notification. End your turn now.";
  });

  readonly toolPropose = Effect.fn("MissionRunner.toolPropose")(function* (
    this: MissionRunner,
    input: CreateMissionInput,
  ) {
    const mission = yield* this.create(input, "agent").pipe(
      Effect.mapError((failure) => new MissionToolRefused({ message: failureText(failure) })),
    );
    return `Mission ${mission.id} is saved as a draft. The owner must start it on your Missions page. Tell the owner.`;
  });

  #settleAgent(agentId: string): void {
    for (const { mission } of this.#store.list(agentId))
      if (mission.state === "running") this.#settleMission(mission.id);
  }

  #settleMission(missionId: string): void {
    const stored = this.#store.get(missionId);
    if (stored?.mission.state !== "running") return;
    const { deliveryId } = stored.runtime;
    if (deliveryId === null || stored.runtime.evaluatedDeliveryId === deliveryId) return;
    const delivery = this.#hooks.delivery(deliveryId);
    if (delivery && BUSY_STATUSES.has(delivery.status)) {
      if (delivery.status === "queued" && this.#workOverdue(stored)) this.#withdraw(missionId, deliveryId);
      return;
    }
    if (this.#settling.has(deliveryId)) return;
    this.#settling.add(deliveryId);
    this.#hooks.run(
      this.#running(missionId, (current) => {
        if (current.runtime.deliveryId !== deliveryId || current.runtime.evaluatedDeliveryId === deliveryId)
          return Effect.void;
        const latest = this.#hooks.delivery(deliveryId);
        if (latest && BUSY_STATUSES.has(latest.status)) return Effect.void;
        return this.#afterTurn(current, latest);
      }).pipe(Effect.ensuring(Effect.sync(() => this.#settling.delete(deliveryId)))),
    );
  }

  #withdraw(missionId: string, deliveryId: string): void {
    if (this.#withdrawing.has(deliveryId)) return;
    this.#withdrawing.add(deliveryId);
    this.#hooks.run(
      this.#running(missionId, (stored) => {
        const { runtime, mission } = stored;
        const overdueReport =
          runtime.turnKind === "report" &&
          mission.ending === "out-of-time" &&
          this.#clock.now() >= Date.parse(runtime.turnQueuedAt ?? mission.deadline) + MISSION_REPORT_START_LIMIT_MS;
        if (
          runtime.deliveryId !== deliveryId ||
          runtime.evaluatedDeliveryId === deliveryId ||
          this.#hooks.delivery(deliveryId)?.status !== "queued" ||
          (!overdueReport && !this.#workOverdue(stored))
        )
          return Effect.void;
        return this.#save({ ...stored, runtime: { ...runtime, withdrawnDeliveryId: deliveryId } }).pipe(
          Effect.andThen(() => this.#hooks.withdraw(mission.agentId, deliveryId)),
          Effect.tap(() =>
            Effect.sync(() => {
              logger.info("A mission turn that did not start was taken back.", { missionId });
              this.#settleMission(missionId);
            }),
          ),
          Effect.catch((failure) =>
            Effect.sync(() =>
              logger.info("A mission turn could not be taken back. It ends by itself.", {
                missionId,
                error: failure.cause,
              }),
            ),
          ),
        );
      }).pipe(Effect.ensuring(Effect.sync(() => this.#withdrawing.delete(deliveryId)))),
    );
  }

  readonly #afterTurn = Effect.fn("MissionRunner.afterTurn")(function* (
    this: MissionRunner,
    stored: StoredMission,
    delivery: MissionDeliveryState | null,
  ) {
    const now = this.#clock.now();
    const turnIds = withDeliveryTurns(stored.runtime.turnIds, delivery);
    const since = stored.runtime.usageSince ?? stored.mission.createdAt;
    const tokens = turnIds.reduce(
      (sum, turnId) => sum + this.#hooks.turnTokens(stored.mission.agentId, turnId, since),
      0,
    );
    const plan = nextPlanSpent(
      { ...stored.mission.spent, tokens },
      planBaselineOf(stored),
      this.#planReading(stored.mission.agentId),
    );
    const progressed = stored.runtime.progressMarks > stored.runtime.progressAtTurnStart;
    const ran = delivery === null || delivery.turnIds.length > 0 || delivery.currentTurnId !== null;
    const failed = delivery?.status === "failed" || delivery?.status === "interrupted";
    const withdrawn =
      delivery?.status === "cancelled" && stored.runtime.withdrawnDeliveryId === stored.runtime.deliveryId;
    const lateReport = stored.runtime.turnKind === "report" && stored.mission.ending === "out-of-time";
    const stopped =
      (delivery?.status === "cancelled" && !withdrawn) ||
      (failed && stored.runtime.stoppedDeliveryId === stored.runtime.deliveryId);
    if (stopped && !lateReport) {
      const paused: StoredMission = {
        mission: {
          ...stored.mission,
          state: "paused",
          spent: plan.spent,
          turns: stored.mission.turns + (ran ? 1 : 0),
          nextTurnAt: null,
          updatedAt: new Date(now).toISOString(),
        },
        runtime: {
          ...stored.runtime,
          turnIds,
          ...planRuntime(plan.baseline),
          evaluatedDeliveryId: stored.runtime.deliveryId,
          turnKind: null,
          answer: null,
        },
      };
      this.#cancelTimer(stored.mission.id);
      yield* this.#save(paused);
      logger.info("A mission paused because its turn was stopped.", { missionId: stored.mission.id });
      return;
    }
    const measured: Mission = {
      ...stored.mission,
      spent: plan.spent,
      turns: stored.mission.turns + (ran ? 1 : 0),
    };
    const runtime = {
      ...stored.runtime,
      turnIds,
      ...planRuntime(plan.baseline),
      evaluatedDeliveryId: stored.runtime.deliveryId,
    };
    if (failed || withdrawn || stopped) {
      const failure =
        stopped || (withdrawn && lateReport)
          ? "lasting"
          : withdrawn
            ? "temporary"
            : missionFailureKind(delivery?.error ?? null);
      const { step, failedTurns, failedReports } = missionStepAfterFailure({
        mission: measured,
        turnKind: stored.runtime.turnKind,
        failure,
        ran,
        progressed,
        failedTurns: stored.runtime.failedTurns,
        failedReports: stored.runtime.failedReports,
        now,
      });
      const retry = step.kind === "turn" ? step.turn : null;
      const next: StoredMission = {
        mission: {
          ...measured,
          turnsWithoutProgress: progressed ? 0 : measured.turnsWithoutProgress,
          updatedAt: new Date(now).toISOString(),
        },
        runtime: {
          ...runtime,
          retryKind: retry,
          answer: retry === "answer" ? stored.runtime.answer : null,
          failedTurns,
          failedReports,
        },
      };
      logger.warn("A mission turn did not end.", {
        missionId: next.mission.id,
        turn: stored.runtime.turnKind,
        status: delivery?.status,
        failure,
        failedTurns,
        failedReports,
        step: step.kind,
      });
      yield* this.#takeStep(
        next,
        step,
        sourceText("error.mission.turnFailed", { detail: delivery?.error ?? sourceText("error.mission.turnLost") }),
      );
      return;
    }
    const { step, turnsWithoutProgress } = missionStepAfterTurn({
      mission: measured,
      turnKind: stored.runtime.turnKind,
      progressed,
      now,
    });
    logger.info("A mission turn ended.", {
      missionId: measured.id,
      turn: stored.runtime.turnKind,
      progressed,
      turnsWithoutProgress,
      step: step.kind,
    });
    yield* this.#takeStep(
      {
        mission: { ...measured, turnsWithoutProgress, updatedAt: new Date(now).toISOString() },
        runtime: { ...runtime, retryKind: null, answer: null, failedTurns: 0 },
      },
      step,
      sourceText("error.mission.noProgress"),
    );
  });

  readonly #takeStep = Effect.fn("MissionRunner.takeStep")(function* (
    this: MissionRunner,
    next: StoredMission,
    step: MissionStep,
    blockReason: string,
  ) {
    switch (step.kind) {
      case "none":
        yield* this.#save(next);
        return;
      case "end":
        yield* this.#end(next, step.state, step.reportMissing);
        return;
      case "block":
        yield* this.#block(next, blockReason.slice(0, MISSION_LIMITS.reason));
        return;
      case "turn": {
        const ending: MissionEnding | null = step.ending ?? next.mission.ending;
        const withEnding: StoredMission = { ...next, mission: { ...next.mission, ending } };
        if (step.delayMs === 0) {
          yield* this.#beginTurn(withEnding, step.turn);
          return;
        }
        const waiting: StoredMission = {
          ...withEnding,
          mission: {
            ...withEnding.mission,
            nextTurnAt: new Date(this.#clock.now() + step.delayMs).toISOString(),
          },
        };
        yield* this.#save(waiting);
        this.#armWait(waiting);
        return;
      }
    }
  });

  #armWait(stored: StoredMission): void {
    this.#cancelTimer(stored.mission.id);
    if (this.#disposed || !ACTIVE_STATES.has(stored.mission.state)) return;
    const running = stored.mission.state === "running";
    const retriesSend = running && sendPending(stored) && stored.runtime.sendAttempts > 0;
    if (!running || (!retriesSend && this.#turnInFlight(stored))) {
      if (stored.runtime.deliveryId !== null && this.#turnInFlight(stored)) this.#armDeadline(stored);
      return;
    }
    const deadline = Date.parse(stored.mission.deadline);
    const nextTurnAt = stored.mission.nextTurnAt === null ? this.#clock.now() : Date.parse(stored.mission.nextTurnAt);
    const at = stored.mission.ending === "out-of-time" ? nextTurnAt : Math.min(nextTurnAt, deadline);
    const missionId = stored.mission.id;
    this.#timers.set(
      missionId,
      this.#clock.schedule(at, () => {
        this.#timers.delete(missionId);
        if (retriesSend) this.#retrySend(missionId);
        else this.#wake(missionId);
      }),
    );
  }

  #armDeadline({ mission, runtime }: StoredMission): void {
    const late = runtime.turnKind === "report" && mission.ending === "out-of-time";
    const queuedAt = Date.parse(runtime.turnQueuedAt ?? mission.deadline);
    const at = late ? queuedAt + MISSION_REPORT_START_LIMIT_MS : Date.parse(mission.deadline);
    this.#timers.set(
      mission.id,
      this.#clock.schedule(at, () => {
        this.#timers.delete(mission.id);
        if (late) this.#reportOverdue(mission.id);
        else this.#deadlineReached(mission.id);
      }),
    );
  }

  #deadlineReached(missionId: string): void {
    const stored = this.#store.get(missionId);
    if (!stored || !ACTIVE_STATES.has(stored.mission.state)) return;
    this.#hooks.expireRequests();
    const { deliveryId } = stored.runtime;
    if (deliveryId !== null && this.#workOverdue(stored) && this.#hooks.delivery(deliveryId)?.status === "queued")
      this.#withdraw(missionId, deliveryId);
    else this.#settleMission(missionId);
  }

  #reportOverdue(missionId: string): void {
    const stored = this.#store.get(missionId);
    const deliveryId = stored?.runtime.deliveryId;
    if (!stored || !deliveryId || stored.mission.state !== "running" || stored.runtime.turnKind !== "report") return;
    if (this.#hooks.delivery(deliveryId)?.status === "queued") this.#withdraw(missionId, deliveryId);
  }

  #retrySend(missionId: string): void {
    const stored = this.#store.get(missionId);
    if (stored?.mission.state !== "running" || !sendPending(stored) || this.#sending.has(missionId)) return;
    if (stored.runtime.turnKind === "report" || !missionTimeUsed(stored.mission, this.#clock.now()))
      this.#runSend(missionId);
    else this.#startTurn(missionId);
  }

  #wake(missionId: string): void {
    this.#startTurn(missionId);
  }

  #startTurn(missionId: string): void {
    this.#hooks.run(
      this.#running(missionId, (stored) => {
        const { deliveryId, evaluatedDeliveryId, retryKind } = stored.runtime;
        if (deliveryId !== null && deliveryId !== evaluatedDeliveryId) return Effect.void;
        const overdue = this.#workOverdue(stored);
        if (sendPending(stored) && (!overdue || this.#lastMessageOpen(stored))) return Effect.void;
        if (!overdue && stored.mission.nextTurnAt && Date.parse(stored.mission.nextTurnAt) > this.#clock.now())
          return Effect.void;
        return this.#beginTurn(stored, retryKind === null || retryKind === "report" ? "continue" : retryKind);
      }),
    );
  }

  #turnInFlight(stored: StoredMission): boolean {
    const { deliveryId } = stored.runtime;
    if (deliveryId === null) return sendPending(stored);
    if (stored.runtime.evaluatedDeliveryId === deliveryId) return false;
    const delivery = this.#hooks.delivery(deliveryId);
    return delivery !== null && BUSY_STATUSES.has(delivery.status);
  }

  #reportToRead({ mission, runtime }: StoredMission): boolean {
    return (
      runtime.turnKind === "report" &&
      mission.ending !== null &&
      runtime.deliveryId !== null &&
      runtime.evaluatedDeliveryId !== runtime.deliveryId
    );
  }

  readonly #beginTurn = Effect.fn("MissionRunner.beginTurn")(function* (
    this: MissionRunner,
    stored: StoredMission,
    asked: MissionTurnKind,
  ) {
    const timeUsed = missionTimeUsed(stored.mission, this.#clock.now());
    const kind: MissionTurnKind = timeUsed ? "report" : asked;
    const ending: MissionEnding | null =
      kind === "report" ? (stored.mission.ending ?? (timeUsed ? "out-of-time" : null)) : null;
    this.#cancelTimer(stored.mission.id);
    if (timeUsed) this.#hooks.expireRequests();
    const { deliveryId, evaluatedDeliveryId } = stored.runtime;
    const replaced =
      deliveryId !== null && evaluatedDeliveryId !== deliveryId ? this.#hooks.delivery(deliveryId) : null;
    const turnIds = withDeliveryTurns(stored.runtime.turnIds, replaced);
    const pending: StoredMission = {
      mission: {
        ...stored.mission,
        turns: stored.mission.turns + (turnIds.length > stored.runtime.turnIds.length ? 1 : 0),
        nextTurnAt: null,
        ending,
        updatedAt: this.#nowIso(),
      },
      runtime: {
        ...stored.runtime,
        turnIds,
        deliveryId: null,
        evaluatedDeliveryId: null,
        turnKind: kind,
        sequence: stored.runtime.sequence + 1,
        sendAttempts: 0,
        retryKind: null,
        turnQueuedAt: this.#nowIso(),
        withdrawnDeliveryId: null,
        stoppedDeliveryId: null,
        progressAtTurnStart: stored.runtime.progressMarks,
      },
    };
    yield* this.#save(pending);
    yield* this.#send(pending);
  });

  #runSend(missionId: string): void {
    this.#hooks.run(
      this.#running(missionId, (stored) => {
        if (!sendPending(stored) || this.#sending.has(missionId)) return Effect.void;
        if (this.#workOverdue(stored) && !this.#lastMessageOpen(stored)) return this.#beginTurn(stored, "report");
        if (stored.mission.nextTurnAt && Date.parse(stored.mission.nextTurnAt) > this.#clock.now()) return Effect.void;
        return this.#send(stored);
      }),
    );
  }

  readonly #send = Effect.fn("MissionRunner.send")(function* (this: MissionRunner, stored: StoredMission) {
    const kind = stored.runtime.turnKind ?? "continue";
    const text = missionTurnPrompt(kind, stored.mission, this.#clock.now(), stored.runtime.answer);
    const key = `mission:${stored.mission.id}:${stored.runtime.sequence}`;
    this.#sending.add(stored.mission.id);
    const sent = yield* this.#hooks
      .send(stored.mission.agentId, text, key, { missionId: stored.mission.id, kind })
      .pipe(
        Effect.map((deliveryId) => ({ ok: true as const, deliveryId })),
        Effect.catch((failure) => Effect.succeed({ ok: false as const, failure })),
        Effect.ensuring(Effect.sync(() => this.#sending.delete(stored.mission.id))),
      );
    const current = this.#store.get(stored.mission.id);
    if (current?.mission.state !== "running" || current.runtime.sequence !== stored.runtime.sequence) return;
    if (!sent.ok) {
      yield* this.#sendFailed(current, sent.failure);
      return;
    }
    const delivered: StoredMission = {
      mission: current.runtime.sendAttempts > 0 ? { ...current.mission, nextTurnAt: null } : current.mission,
      runtime: { ...current.runtime, deliveryId: sent.deliveryId, sendAttempts: 0 },
    };
    yield* this.#save(delivered);
    this.#armWait(delivered);
    this.#settleMission(stored.mission.id);
  });

  readonly #sendFailed = Effect.fn("MissionRunner.sendFailed")(function* (
    this: MissionRunner,
    stored: StoredMission,
    failure: MissionOperationFailed,
  ) {
    const { mission, runtime } = stored;
    if (mission.state !== "running") {
      logger.warn("A mission turn was not sent, and the mission does not run now.", {
        missionId: mission.id,
        state: mission.state,
        error: failure.cause,
      });
      return;
    }
    const retryMs =
      this.#hooks.agentExists(mission.agentId) && transientFailure(failure.cause)
        ? missionSendRetryMs(runtime.sendAttempts)
        : null;
    if (retryMs !== null) {
      const waiting: StoredMission = {
        mission: {
          ...mission,
          nextTurnAt: new Date(this.#clock.now() + retryMs).toISOString(),
          updatedAt: this.#nowIso(),
        },
        runtime: { ...runtime, sendAttempts: runtime.sendAttempts + 1 },
      };
      logger.warn("Could not send a mission turn. Marion Agent tries again.", {
        missionId: mission.id,
        attempt: waiting.runtime.sendAttempts,
        retryMs,
        error: failure.cause,
      });
      yield* this.#save(waiting);
      this.#armWait(waiting);
      return;
    }
    logger.error("Could not send a mission turn.", {
      missionId: mission.id,
      attempts: runtime.sendAttempts,
      error: failure.cause,
    });
    if (runtime.turnKind === "report" && mission.ending === "out-of-time") {
      yield* this.#end({ mission, runtime: { ...runtime, sendAttempts: 0 } }, "out-of-time", true);
      return;
    }
    yield* this.#block(
      { mission, runtime: { ...runtime, turnKind: null, sendAttempts: 0 } },
      sourceText("error.mission.sendFailed", { detail: failureText(failure) }),
    );
  });

  readonly #block = Effect.fn("MissionRunner.block")(function* (
    this: MissionRunner,
    stored: StoredMission,
    reason: string,
  ) {
    const mission: Mission = {
      ...stored.mission,
      state: "blocked",
      blockedReason: reason,
      nextTurnAt: null,
      updatedAt: this.#nowIso(),
    };
    const blocked: StoredMission = { mission, runtime: stored.runtime };
    yield* this.#save(blocked);
    this.#armWait(blocked);
    logger.warn("A mission is blocked.", { missionId: mission.id, agentId: mission.agentId });
    this.#alert("blocked", mission);
  });

  readonly #end = Effect.fn("MissionRunner.end")(function* (
    this: MissionRunner,
    stored: StoredMission,
    state: MissionEndedState,
    reportMissing?: true,
  ) {
    this.#cancelTimer(stored.mission.id);
    const now = this.#nowIso();
    const mission: Mission = {
      ...stored.mission,
      state,
      nextTurnAt: null,
      endedAt: now,
      updatedAt: now,
      ...(reportMissing ? { reportMissing } : {}),
    };
    yield* this.#save({ mission, runtime: stored.runtime });
    logger.info("A mission ended.", { missionId: mission.id, state, turns: mission.turns });
    if (state !== "stopped") this.#alert("done", mission);
    return mission;
  });

  #alert(kind: MissionAlert["kind"], mission: Mission): void {
    this.#hooks.emit({
      type: "mission-alert",
      alert: {
        kind,
        missionId: mission.id,
        agentId: mission.agentId,
        threadId: this.#hooks.agentThreadId(mission.agentId),
        state: mission.state,
        objective: mission.objective,
        reason: mission.blockedReason,
      },
    });
  }

  #reportFailure(mission: Mission, failure: MissionOperationFailed): void {
    logger.error("A mission step failed.", { missionId: mission.id, error: failure.cause });
    this.#hooks.emitError("mission_step_failed", failure.cause, mission.agentId);
  }

  readonly #save = Effect.fn("MissionRunner.save")(function* (this: MissionRunner, stored: StoredMission) {
    yield* Effect.try({
      try: () => this.#store.save(stored),
      catch: (cause) => {
        logger.error("Could not save a mission.", { missionId: stored.mission.id, error: cause });
        return refused("error.mission.saveFailed");
      },
    });
    if (this.#marks) this.#indexMarks(this.#marks, stored);
    this.#changed(stored.mission.agentId);
  });

  #changed(agentId: string): void {
    this.#hooks.emit({ type: "missions-changed", agentId });
  }

  readonly #require = Effect.fn("MissionRunner.require")(function* (this: MissionRunner, missionId: string) {
    const stored = this.#store.get(missionId);
    if (!stored) return yield* refused("error.mission.notFound");
    return stored;
  });

  readonly #checkDeadline = Effect.fn("MissionRunner.checkDeadline")(function* (this: MissionRunner, deadline: string) {
    const at = Date.parse(deadline);
    const now = this.#clock.now();
    if (!Number.isFinite(at) || at <= now) return yield* refused("error.mission.deadlinePast");
    if (at - now > MISSION_LIMITS.maxDurationMs) return yield* refused("error.mission.deadlineFar");
  });

  #activeMission(agentId: string): StoredMission | null {
    return this.#store.list(agentId).find(({ mission }) => ACTIVE_STATES.has(mission.state)) ?? null;
  }

  #otherActive(mission: Mission): boolean {
    return this.#store
      .list(mission.agentId)
      .some((other) => other.mission.id !== mission.id && ACTIVE_STATES.has(other.mission.state));
  }

  #planReading(agentId: string): PlanReading | null {
    const plan = this.#hooks.agentPlan(agentId);
    return plan ? readPlanWindow(this.#usage, plan.provider, plan.accountId) : null;
  }

  #cancelTimer(missionId: string): void {
    this.#timers.get(missionId)?.();
    this.#timers.delete(missionId);
  }

  #nowIso(): string {
    return new Date(this.#clock.now()).toISOString();
  }
}

class MissionToolRefused extends Schema.TaggedError<MissionToolRefused>()("MissionToolRefused", {
  message: Schema.String,
}) {}

function toolRefused(message: string): MissionToolRefused {
  return new MissionToolRefused({ message });
}

function planBaselineOf({ runtime }: StoredMission): PlanBaseline | null {
  return runtime.planBaseline === null ? null : { percent: runtime.planBaseline, source: runtime.planSource };
}

function planRuntime(baseline: PlanBaseline | null) {
  return { planBaseline: baseline?.percent ?? null, planSource: baseline?.source ?? null };
}

function sendPending({ runtime }: StoredMission): boolean {
  return runtime.turnKind !== null && runtime.deliveryId === null && runtime.evaluatedDeliveryId === null;
}

function criterionId(): string {
  return `c-${randomUUID().slice(0, 8)}`;
}

export function failureText(failure: MissionOperationFailed): string {
  return failure.cause instanceof Error ? failure.cause.message : sourceText("error.mission.saveFailed");
}
