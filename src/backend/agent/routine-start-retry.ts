import type { AgentProvider } from "../agent-client";
import type { SleepSafeClock } from "../wake-clock";

const DELAYS_MS: readonly number[] = [5 * 60_000, 15 * 60_000, 30 * 60_000];

export interface RoutineStartRetryOptions {
  clock: SleepSafeClock;
  retry(deliveryId: string, agentId: string, provider: AgentProvider): void;
}

interface Wait {
  readonly agentId: string;
  readonly provider: AgentProvider;
  readonly attempts: number;
  cancelTimer: (() => void) | null;
}

export class RoutineStartRetry {
  readonly #clock: SleepSafeClock;
  readonly #retry: RoutineStartRetryOptions["retry"];
  readonly #waits = new Map<string, Wait>();

  constructor(options: RoutineStartRetryOptions) {
    this.#clock = options.clock;
    this.#retry = options.retry;
  }

  schedule(deliveryId: string, agentId: string, provider: AgentProvider, repeatLast = false): boolean {
    const current = this.#waits.get(deliveryId);
    current?.cancelTimer?.();
    const attempts = current?.attempts ?? 0;
    const delayMs = DELAYS_MS[attempts] ?? (repeatLast ? DELAYS_MS.at(-1) : undefined);
    if (delayMs === undefined) {
      if (current) current.cancelTimer = null;
      return false;
    }
    const wait: Wait = { agentId, provider, attempts: attempts + 1, cancelTimer: null };
    wait.cancelTimer = this.#clock.schedule(this.#clock.now() + delayMs, () => {
      if (this.#waits.get(deliveryId) !== wait) return;
      wait.cancelTimer = null;
      this.#retry(deliveryId, agentId, provider);
    });
    this.#waits.set(deliveryId, wait);
    return true;
  }

  waiting(deliveryId: string, provider: AgentProvider): boolean {
    const wait = this.#waits.get(deliveryId);
    return Boolean(wait?.cancelTimer) && wait?.provider === provider;
  }

  agentWaits(agentId: string): boolean {
    for (const wait of this.#waits.values()) if (wait.agentId === agentId && wait.cancelTimer) return true;
    return false;
  }

  providerResumed(provider: AgentProvider): void {
    for (const wait of this.#waits.values()) {
      if (wait.provider !== provider || !wait.cancelTimer) continue;
      wait.cancelTimer();
      wait.cancelTimer = null;
    }
  }

  forget(deliveryId: string): void {
    const wait = this.#waits.get(deliveryId);
    wait?.cancelTimer?.();
    this.#waits.delete(deliveryId);
  }

  forgetAgent(agentId: string): void {
    for (const [deliveryId, wait] of this.#waits) if (wait.agentId === agentId) this.forget(deliveryId);
  }

  dispose(): void {
    for (const deliveryId of [...this.#waits.keys()]) this.forget(deliveryId);
  }
}
