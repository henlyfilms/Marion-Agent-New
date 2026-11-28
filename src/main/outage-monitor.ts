import type { ConnectivityNotice, FailureGroup } from "@openbot/contracts/ipc";
import { type CauseCode, classifyFailure } from "@openbot/user-errors/failure-cause";

const NETWORK_CAUSES: ReadonlySet<CauseCode> = new Set(["network", "timeout"]);
const PROVIDER_CAUSES: ReadonlySet<CauseCode> = new Set([
  "rate_limit",
  "usage_limit",
  "billing",
  "provider_unavailable",
  "provider_internal_error",
]);

export function failureGroup(cause: CauseCode): FailureGroup {
  if (NETWORK_CAUSES.has(cause)) return "network";
  if (PROVIDER_CAUSES.has(cause)) return "provider";
  return "runner";
}

export function failureGroupOf(error: unknown): FailureGroup {
  return failureGroup(classifyFailure(error));
}

export interface OutageMonitorOptions {
  notify: (notice: ConnectivityNotice) => void;
  isOnline: () => boolean;
  now?: () => number;
  newId?: () => string;
  shortSleepMs?: number;
  steadyReads?: number;
}

interface OpenOutage {
  id: string;
  startedAt: number;
}

export class OutageMonitor {
  readonly #notify: OutageMonitorOptions["notify"];
  readonly #isOnline: () => boolean;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #shortSleepMs: number;
  readonly #steadyReads: number;
  #outage: OpenOutage | null = null;
  #sleptAt: number | null = null;
  #offlineReads = 0;
  #onlineReads = 0;

  constructor(options: OutageMonitorOptions) {
    this.#notify = options.notify;
    this.#isOnline = options.isOnline;
    this.#now = options.now ?? Date.now;
    this.#newId = options.newId ?? (() => crypto.randomUUID());
    this.#shortSleepMs = options.shortSleepMs ?? 60_000;
    this.#steadyReads = options.steadyReads ?? 2;
  }

  get open(): boolean {
    return this.#outage !== null;
  }

  #begin(kind: "offline" | "woke"): void {
    if (this.#outage) return;
    const outage = { id: this.#newId(), startedAt: this.#now() };
    this.#outage = outage;
    this.#onlineReads = 0;
    this.#notify({ kind, outageId: outage.id, at: outage.startedAt, downForMs: null });
  }

  #recover(): void {
    const outage = this.#outage;
    if (!outage) return;
    this.#outage = null;
    this.#offlineReads = 0;
    const at = this.#now();
    this.#notify({ kind: "recovered", outageId: outage.id, at, downForMs: Math.max(0, at - outage.startedAt) });
  }

  check(): void {
    if (this.#sleptAt !== null) return;
    if (this.#isOnline()) {
      this.#offlineReads = 0;
      this.#onlineReads += 1;
      if (this.#outage && this.#onlineReads >= this.#steadyReads) this.#recover();
      return;
    }
    this.#onlineReads = 0;
    this.#offlineReads += 1;
    if (this.#offlineReads >= this.#steadyReads) this.#begin("offline");
  }

  suspended(): void {
    this.#sleptAt = this.#now();
  }

  resumed(): void {
    const sleptAt = this.#sleptAt;
    this.#sleptAt = null;
    if (sleptAt !== null && this.#now() - sleptAt >= this.#shortSleepMs) this.#begin("woke");
  }

  failed(error: unknown): FailureGroup {
    const group = failureGroupOf(error);
    this.failedWith(group);
    return group;
  }

  failedWith(group: FailureGroup): void {
    if (group !== "network" || this.#sleptAt !== null) return;
    if (!this.#isOnline()) this.#begin("offline");
  }

  workResumed(): void {
    if (this.#outage && this.#isOnline()) this.#recover();
  }
}
