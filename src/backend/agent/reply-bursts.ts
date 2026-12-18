import type { QueueDelivery } from "@marion/contracts/ipc";
import { createMarionLogger } from "@marion/logging";
import { Effect } from "effect";

const logger = createMarionLogger("reply-bursts");

interface ReplyBurstCandidate {
  delivery: QueueDelivery;
  independent: boolean;
}

export interface ReplyBurstHooks {
  limit(): number;
  mayRun(agentId: string): boolean;
  ownerSteers(agentId: string): boolean;
  runningSenders(agentId: string): ReadonlySet<string> | null;
  queued(agentId: string): readonly ReplyBurstCandidate[];
  taskActive(agentId: string, taskId: string): boolean;
  room(agentId: string): number;
  dispatch(agentId: string, deliveryId: string): Effect.Effect<string, unknown>;
}

interface DispatchedTask {
  sender: string;
  deliveryId: string;
}

export function burstSender(delivery: QueueDelivery): string {
  if (delivery.sender.kind === "agent") return `agent:${delivery.sender.agentId}`;
  if (delivery.sender.kind === "routine") return `routine:${delivery.sender.routineId}`;
  if (delivery.sender.kind === "mission") return `mission:${delivery.sender.missionId}`;
  return "person";
}

export class ReplyBursts {
  readonly #hooks: ReplyBurstHooks;
  readonly #tasks = new Map<string, Map<string, DispatchedTask>>();
  readonly #running = new Set<string>();
  readonly #again = new Set<string>();

  constructor(hooks: ReplyBurstHooks) {
    this.#hooks = hooks;
  }

  request(agentId: string): Effect.Effect<void> {
    return Effect.suspend(() => {
      if (this.#running.has(agentId)) {
        this.#again.add(agentId);
        return Effect.void;
      }
      this.#running.add(agentId);
      return this.#rounds(agentId).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.#running.delete(agentId);
            this.#again.delete(agentId);
          }),
        ),
      );
    });
  }

  #rounds(agentId: string): Effect.Effect<void> {
    return Effect.gen({ self: this }, function* () {
      for (;;) {
        this.#again.delete(agentId);
        yield* this.#round(agentId);
        if (!this.#again.has(agentId)) return;
      }
    });
  }

  readonly #round = Effect.fn("ReplyBursts.round")(function* (this: ReplyBursts, agentId: string) {
    const dispatched = this.#prune(agentId);
    const limit = this.#hooks.limit();
    if (limit <= 0 || !this.#hooks.mayRun(agentId)) return;
    const running = this.#hooks.runningSenders(agentId);
    if (running === null) return;
    const blocked = new Set(running);
    for (const task of dispatched.values()) blocked.add(task.sender);
    let free = Math.min(limit - dispatched.size, this.#hooks.room(agentId));
    const ownerSteers = this.#hooks.ownerSteers(agentId);
    for (const { delivery, independent } of this.#hooks.queued(agentId)) {
      if (free <= 0) break;
      const sender = burstSender(delivery);
      const eligible = independent && !blocked.has(sender) && (delivery.sender.kind === "agent" || !ownerSteers);
      blocked.add(sender);
      if (!eligible) continue;
      const taskId = yield* this.#hooks.dispatch(agentId, delivery.id).pipe(
        Effect.catch((cause) =>
          Effect.sync(() => {
            logger.warn("A queued message stays in the queue: it could not move to a parallel thread.", {
              agentId,
              deliveryId: delivery.id,
              error: cause,
            });
            return null;
          }),
        ),
      );
      if (taskId === null) continue;
      dispatched.set(taskId, { sender, deliveryId: delivery.id });
      free -= 1;
      logger.info("A queued message runs in a parallel thread while the agent is busy.", {
        agentId,
        deliveryId: delivery.id,
        taskId,
        sender: delivery.sender.kind,
        parallel: dispatched.size,
        limit,
      });
    }
  });

  #prune(agentId: string): Map<string, DispatchedTask> {
    const dispatched = this.#tasks.get(agentId) ?? new Map<string, DispatchedTask>();
    this.#tasks.set(agentId, dispatched);
    for (const taskId of [...dispatched.keys()])
      if (!this.#hooks.taskActive(agentId, taskId)) dispatched.delete(taskId);
    return dispatched;
  }
}
