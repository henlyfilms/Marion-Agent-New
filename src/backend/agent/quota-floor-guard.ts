import type { AccountUsage, AccountUsageLimit, AgentProviderId } from "@marion/contracts/ipc";
import { createMarionLogger } from "@marion/logging";
import { Effect, Semaphore } from "effect";
import { writeJsonFileAtomically } from "../atomic-json-file";
import {
  QUOTA_FLOOR_PROVIDER,
  type QuotaFloorDecision,
  quotaFloorDecision,
  quotaFloorFile,
  quotaFloorLimit,
} from "./quota-floor";

const logger = createMarionLogger("quota-floor");

const MAX_RESET_TIMER_MS = 6 * 60 * 60_000;

export interface QuotaFloorGuardOptions {
  readonly reservePercent: () => number;
  readonly stateFile: string | null;
  readonly now?: () => number;
}

export class QuotaFloorGuard {
  readonly #options: QuotaFloorGuardOptions;
  readonly #listeners = new Set<() => void>();
  readonly #writes = Semaphore.makeUnsafe(1);
  #limit: AccountUsageLimit | null = null;
  #observedAt: number | null = null;
  #paused = false;
  #unknownLogged = false;
  #resetTimer: NodeJS.Timeout | null = null;

  constructor(options: QuotaFloorGuardOptions) {
    this.#options = options;
  }

  decision(model?: string | null): QuotaFloorDecision {
    return quotaFloorDecision({
      limit: this.#limit,
      reservePercent: this.#options.reservePercent(),
      now: this.#now(),
      model,
    });
  }

  holds(provider: AgentProviderId, model?: string | null): boolean {
    if (provider !== QUOTA_FLOOR_PROVIDER) return false;
    const decision = this.decision(model);
    if (decision.state === "unknown") this.#logUnknown();
    return decision.state === "paused";
  }

  observe(usage: AccountUsage): void {
    const limit = quotaFloorLimit(usage);
    if (!limit) return;
    this.#limit = structuredClone(limit);
    this.#observedAt = this.#now();
    this.#evaluate();
  }

  reserveChanged(): void {
    this.#evaluate();
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  dispose(): void {
    if (this.#resetTimer) clearTimeout(this.#resetTimer);
    this.#resetTimer = null;
    this.#listeners.clear();
  }

  #evaluate(): void {
    const decision = this.decision();
    if (decision.state === "unknown") this.#logUnknown();
    const paused = decision.state === "paused";
    this.#armResetTimer(paused ? decision.resetsAt : null);
    this.#writeState(decision);
    if (paused === this.#paused) return;
    this.#paused = paused;
    if (paused)
      logger.info("Gemini quota is below the reserve. Low-priority background work waits.", {
        remainingPercent: decision.remainingPercent,
        reservePercent: decision.reservePercent,
      });
    else logger.info("Gemini quota is above the reserve again. Low-priority background work continues.");
    for (const listener of [...this.#listeners]) {
      try {
        listener();
      } catch (error) {
        logger.warn("A Gemini quota floor listener failed.", { error });
      }
    }
  }

  #armResetTimer(resetsAt: number | null): void {
    if (this.#resetTimer) clearTimeout(this.#resetTimer);
    this.#resetTimer = null;
    if (resetsAt === null) return;
    const delay = Math.min(Math.max(0, resetsAt - this.#now()) + 1_000, MAX_RESET_TIMER_MS);
    this.#resetTimer = setTimeout(() => {
      this.#resetTimer = null;
      this.#evaluate();
    }, delay);
    this.#resetTimer.unref?.();
  }

  #logUnknown(): void {
    if (this.#unknownLogged) return;
    this.#unknownLogged = true;
    logger.info("Gemini quota usage is unknown. Low-priority background work does not wait for it.");
  }

  #writeState(decision: QuotaFloorDecision): void {
    const path = this.#options.stateFile;
    if (path === null) return;
    const content = quotaFloorFile(decision, this.#observedAt ?? this.#now());
    Effect.runFork(
      this.#writes
        .withPermit(writeJsonFileAtomically(path, content, { createDirectory: true }))
        .pipe(
          Effect.catch((failure) =>
            Effect.sync(() => logger.warn("Could not write the Gemini quota floor file.", { error: failure.cause })),
          ),
        ),
    );
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }
}
