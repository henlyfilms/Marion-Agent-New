import { isDynamicRecord, isOneOf } from "@marion/contracts/runtime-values";
import { createMarionLogger } from "@marion/logging";
import { Effect, Semaphore } from "effect";
import {
  CODER_WAKE_STOP_REASONS,
  type CoderWakeResult,
  coderRequestSchema,
  type ParkedCoderRequest,
} from "../backend/agent/personal-tools";
import { ToolOperationFailed } from "../backend/agent/tool-operation";
import { PreferenceStore } from "./preference-file";

const RECHECK_MS = 15 * 60_000;
const MAX_TIMER_MS = 2_147_483_647;
const logger = createMarionLogger("parked-coder-requests");

type WakeRequest = (request: ParkedCoderRequest) => Effect.Effect<CoderWakeResult, ToolOperationFailed>;

function decode(value: unknown): { requests: Record<string, ParkedCoderRequest> } | null {
  if (!isDynamicRecord(value) || value.version !== 1 || !isDynamicRecord(value.requests)) return null;
  const requests: Record<string, ParkedCoderRequest> = {};
  for (const [runId, row] of Object.entries(value.requests)) {
    if (!/^[a-f0-9]{16}$/u.test(runId) || !isDynamicRecord(row) || typeof row.agentId !== "string") continue;
    const { wakeAt, generation } = row;
    if (wakeAt !== null && (typeof wakeAt !== "number" || !Number.isFinite(wakeAt))) continue;
    if (typeof generation !== "number" || !Number.isSafeInteger(generation) || generation < 1) continue;
    const decoded = coderRequestSchema.safeParse(row.request);
    if (!decoded.success) continue;
    const stopped = isOneOf(CODER_WAKE_STOP_REASONS, row.wakeStopped) ? row.wakeStopped : undefined;
    requests[runId] = {
      runId,
      agentId: row.agentId,
      wakeAt: stopped ? null : (wakeAt ?? Date.now()),
      generation,
      request: decoded.data,
      ...(stopped ? { wakeStopped: stopped } : {}),
      ...(typeof row.wakeReceiptId === "string" ? { wakeReceiptId: row.wakeReceiptId } : {}),
      ...(typeof row.threadId === "string" ? { threadId: row.threadId } : {}),
      ...(typeof row.turnId === "string" ? { turnId: row.turnId } : {}),
    };
  }
  return { requests };
}

export class ParkedCoderRequests {
  readonly #store: PreferenceStore<{ requests: Record<string, ParkedCoderRequest> }>;
  readonly #sweepLock = Semaphore.makeUnsafe(1);
  #timer: ReturnType<typeof setTimeout> | null = null;
  #wake: WakeRequest | null = null;

  constructor(path: string) {
    this.#store = new PreferenceStore({ path, defaultValue: { requests: {} }, decode });
  }

  load() {
    return this.#store.load();
  }

  get(agentId: string, runId: string) {
    const row = this.#store.get().requests[runId];
    return row?.agentId === agentId ? row : undefined;
  }

  has(agentId: string): boolean {
    return Object.values(this.#store.get().requests).some((row) => row.agentId === agentId);
  }

  park(request: ParkedCoderRequest): Effect.Effect<void, ToolOperationFailed> {
    return this.#store
      .update(({ requests }) => {
        const prior = requests[request.runId];
        return prior && prior.generation >= request.generation
          ? { requests }
          : {
              requests: { ...requests, [request.runId]: request },
            };
      })
      .pipe(
        Effect.mapError(({ cause }) => new ToolOperationFailed({ cause })),
        Effect.tap(() => Effect.sync(() => this.#arm())),
        Effect.asVoid,
      );
  }

  discard(agentId: string, runId: string): Effect.Effect<void, ToolOperationFailed> {
    return this.#store
      .update(({ requests }) => {
        if (requests[runId]?.agentId !== agentId) return { requests };
        const { [runId]: _removed, ...remaining } = requests;
        return { requests: remaining };
      })
      .pipe(
        Effect.mapError(({ cause }) => new ToolOperationFailed({ cause })),
        Effect.tap(() => Effect.sync(() => this.#arm())),
        Effect.asVoid,
      );
  }

  start(wake: WakeRequest): void {
    this.#wake = wake;
    this.#arm();
  }

  sweep(now = Date.now()): Effect.Effect<void> {
    return this.#sweepLock
      .withPermit(
        Effect.gen({ self: this }, function* () {
          const wake = this.#wake;
          if (!wake) return;
          for (const request of Object.values(this.#store.get().requests)) {
            if (request.wakeAt === null || request.wakeAt > now) continue;
            if (!this.get(request.agentId, request.runId)) continue;
            const result = yield* wake(request).pipe(Effect.catch(() => Effect.succeed({ status: "retry" } as const)));
            if (this.#wake !== wake) return;
            yield* this.#store
              .update(({ requests }) => {
                const current = requests[request.runId];
                if (!current || current.generation !== request.generation) return { requests };
                if (result.status === "discarded") {
                  const { [request.runId]: _removed, ...remaining } = requests;
                  return { requests: remaining };
                }
                const receipt =
                  result.status === "pending" || result.status === "stopped" ? result.receiptId : undefined;
                return {
                  requests: {
                    ...requests,
                    [request.runId]: {
                      ...current,
                      wakeAt: result.status === "stopped" ? null : now + RECHECK_MS,
                      ...(receipt ? { wakeReceiptId: receipt } : {}),
                      ...(result.status === "stopped" ? { wakeStopped: result.reason } : {}),
                    },
                  },
                };
              })
              .pipe(
                Effect.catch(({ cause }) =>
                  Effect.sync(() => logger.warn("Could not save the Builder wake.", { error: cause })),
                ),
              );
          }
        }),
      )
      .pipe(Effect.ensuring(Effect.sync(() => this.#arm())));
  }

  stop(): void {
    this.#wake = null;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
  }

  #arm(): void {
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = null;
    if (!this.#wake) return;
    const due = Math.min(
      ...Object.values(this.#store.get().requests).flatMap(({ wakeAt }) => (wakeAt === null ? [] : [wakeAt])),
    );
    if (!Number.isFinite(due)) return;
    this.#timer = setTimeout(
      () => Effect.runFork(this.sweep()),
      Math.min(MAX_TIMER_MS, Math.max(250, due - Date.now())),
    );
    this.#timer.unref?.();
  }
}
