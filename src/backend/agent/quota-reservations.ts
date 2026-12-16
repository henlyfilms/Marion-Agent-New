import {
  type AccountUsage,
  type AgentProviderId,
  accountUsageCoversModel,
  agentProviderDescriptor,
  DEFAULT_PROVIDER_ACCOUNT_ID,
} from "@marion/contracts/ipc";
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
  reserve(recovery?: boolean, ownerTry?: boolean): QuotaAdmission;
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

function windowIsCurrent(window: QuotaWindow, now: number): boolean {
  return window.resetsAt === null || window.resetsAt * 1_000 > now;
}

const RECENT_USAGE_MS = 5 * 60_000;
export const UNKNOWN_USAGE_TURN_LIMIT = 4;

interface RecentWindow {
  window: QuotaWindow;
  models: Set<string>;
  observedAt: number;
}

export class QuotaReservations {
  readonly #recent = new Map<string, Map<string, RecentWindow>>();
  readonly #active = new Set<{ account: string; windows: readonly QuotaWindow[]; uncertain: boolean }>();
  readonly #released: (scope: QuotaScope) => void;

  constructor(released: (scope: QuotaScope) => void = () => {}) {
    this.#released = released;
  }

  reading(scope: QuotaScope, usage: AccountUsage): QuotaReading {
    const accountId = scope.accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
    const account = JSON.stringify([scope.provider, accountId]);
    const metered =
      agentProviderDescriptor(scope.provider).reportsUsage && accountUsageCoversModel(scope.provider, scope.model);
    const reading = quotaWindows(usage, scope.provider, scope.model, accountId);
    const observedAt = Date.now();
    const recent = this.#recent.get(account) ?? new Map<string, RecentWindow>();
    const observed = new Set<string>();
    for (const window of reading.windows) {
      if (!windowIsCurrent(window, observedAt)) continue;
      observed.add(window.bucket);
      const models = recent.get(window.bucket)?.models ?? new Set<string>();
      models.add(scope.model);
      recent.set(window.bucket, { window, models, observedAt });
    }
    if (recent.size > 0) this.#recent.set(account, recent);

    const snapshot = () => {
      const now = Date.now();
      const windows: QuotaWindow[] = [];
      const current = this.#recent.get(account);
      for (const [bucket, sample] of current ?? []) {
        const confirmedHold = sample.window.usedPercent >= 100 && sample.window.resetsAt !== null;
        const sampleExpired = now - sample.observedAt >= RECENT_USAGE_MS;
        if (!windowIsCurrent(sample.window, now) || (sampleExpired && !confirmedHold)) {
          current?.delete(bucket);
          continue;
        }
        if (metered && (sample.window.shared || sample.models.has(scope.model))) windows.push(sample.window);
      }
      if (current?.size === 0) this.#recent.delete(account);
      const complete =
        reading.complete &&
        now - observedAt < RECENT_USAGE_MS &&
        observed.size === reading.windows.length &&
        windows.length > 0 &&
        windows.every(({ bucket }) => observed.has(bucket));
      const active = [...this.#active].filter((lease) => lease.account === account);
      return { windows, complete, active };
    };
    const pressure = ({ windows, complete, active }: ReturnType<typeof snapshot>, recovery: boolean): QuotaPressure => {
      const reached: QuotaWindow[] = [];
      let waitsForRelease = true;
      for (const window of windows) {
        const outstanding = active.filter(
          (lease) => lease.uncertain || lease.windows.some((previous) => overlaps(previous, window)),
        ).length;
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
      if (reached.length === 0 && metered && !complete && active.length >= UNKNOWN_USAGE_TURN_LIMIT)
        return { limited: true, resetsAt: null, waitsForRelease: true, exhausted: false };
      return {
        limited: reached.length > 0,
        resetsAt,
        waitsForRelease: reached.length > 0 && waitsForRelease,
        exhausted: reached.some(({ usedPercent }) => usedPercent >= 100),
      };
    };
    return {
      check: () => {
        const current = snapshot();
        const state = pressure(current, false);
        return state.limited || current.complete ? state : null;
      },
      reserve: (recovery, ownerTry) => {
        const current = snapshot();
        const state = pressure(current, recovery === true);
        if (state.limited && !(ownerTry && state.exhausted)) return state;
        const active = { account, windows: current.windows, uncertain: metered && !current.complete };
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
