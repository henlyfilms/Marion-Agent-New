import { IDLE_HIBERNATE_MS } from "./computer-rules";

export interface IdleSweepInput {
  running: readonly string[];
  now: number;
  alwaysOn(agentId: string): boolean;
  busy(agentId: string): boolean;
}

export class IdleHibernation {
  readonly #lastUse = new Map<string, number>();
  readonly #idleMs: number;

  constructor(idleMs: number = IDLE_HIBERNATE_MS) {
    this.#idleMs = idleMs;
  }

  touch(agentId: string, now: number): void {
    this.#lastUse.set(agentId, now);
  }

  forget(agentId: string): void {
    this.#lastUse.delete(agentId);
  }

  due(input: IdleSweepInput): string[] {
    const running = new Set(input.running);
    for (const agentId of this.#lastUse.keys()) if (!running.has(agentId)) this.#lastUse.delete(agentId);
    const due: string[] = [];
    for (const agentId of running) {
      if (input.alwaysOn(agentId) || input.busy(agentId)) {
        this.#lastUse.set(agentId, input.now);
        continue;
      }
      const lastUse = this.#lastUse.get(agentId);
      if (lastUse === undefined) {
        this.#lastUse.set(agentId, input.now);
        continue;
      }
      if (input.now - lastUse >= this.#idleMs) due.push(agentId);
    }
    return due;
  }
}
