import { type AccountUsage, type AgentProviderId, DEFAULT_PROVIDER_ACCOUNT_ID } from "@marion/contracts/ipc";
import { type QuotaWindow, quotaWindows } from "./account-usage";

export interface QuotaScope {
  provider: AgentProviderId;
  accountId: string | null;
  model: string;
}

export type QuotaLease = () => void;

interface QuotaPressure {
  limited: boolean;
  resetsAt: number | null;
  waitsForRelease: boolean;
  exhausted: boolean;
}

type QuotaAdmission = { lease: QuotaLease } | QuotaPressure;

export interface QuotaReading {
  check(): QuotaPressure | null;
  reserve(recovery?: boolean): QuotaAdmission;
}

function overlaps(left: QuotaWindow, right: QuotaWindow): boolean {
  if (left.bucket !== right.bucket) return false;
  if (left.resetsAt === null || right.resetsAt === null || left.resetsAt === right.resetsAt) return true;
  if (!left.windowDurationMins || !right.windowDurationMins) return false;
  return (
    left.resetsAt - left.windowDurationMins * 60 < right.resetsAt &&
    right.resetsAt - right.windowDurationMins * 60 < left.resetsAt
  );
}

export class QuotaReservations {
  readonly #active = new Set<{ scope: QuotaScope; windows: readonly QuotaWindow[] }>();
  readonly #released: (scope: QuotaScope) => void;

  constructor(released: (scope: QuotaScope) => void = () => {}) {
    this.#released = released;
  }

  reading(scope: QuotaScope, usage: AccountUsage): QuotaReading {
    const reading = quotaWindows(usage, scope.provider, scope.model, scope.accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID);
    const windows = reading.windows;
    const pressure = (now: number, recovery: boolean): QuotaPressure => {
      const reached: QuotaWindow[] = [];
      let waitsForRelease = true;
      for (const window of windows) {
        if (window.resetsAt !== null && window.resetsAt * 1_000 <= now) continue;
        let outstanding = 0;
        for (const active of this.#active) {
          if (active.scope.provider !== scope.provider || active.scope.accountId !== scope.accountId) continue;
          if (active.windows.some((previous) => overlaps(previous, window))) outstanding += 1;
          else if (active.windows.length === 0) outstanding += 1;
        }
        const reserve = recovery
          ? 0
          : scope.provider === "claude" && (window.windowDurationMins ?? 0) >= 10_080
            ? 1
            : 2;
        if (window.usedPercent + outstanding + reserve + 1 < 100) continue;
        reached.push(window);
        if (window.usedPercent + reserve + 1 >= 100) waitsForRelease = false;
      }
      const resetsAt = reached.every((window) => window.resetsAt !== null)
        ? Math.max(0, ...reached.map((window) => (window.resetsAt ?? 0) * 1_000)) || null
        : null;
      return {
        limited: reached.length > 0,
        resetsAt,
        waitsForRelease: reached.length > 0 && waitsForRelease,
        exhausted: reached.some(({ usedPercent }) => usedPercent >= 100),
      };
    };
    return {
      check: () => {
        const now = Date.now();
        const state = pressure(now, false);
        const complete =
          reading.complete && windows.every((window) => window.resetsAt === null || window.resetsAt * 1_000 > now);
        return state.limited || complete ? state : null;
      },
      reserve: (recovery) => {
        const now = Date.now();
        const state = pressure(now, recovery === true);
        if (state.limited) return state;
        const active = {
          scope,
          windows: windows.filter((window) => window.resetsAt === null || window.resetsAt * 1_000 > now),
        };
        this.#active.add(active);
        return {
          lease: () => {
            if (this.#active.delete(active)) this.#released(scope);
          },
        };
      },
    };
  }
}
