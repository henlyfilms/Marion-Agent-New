import { copyFile } from "node:fs/promises";
import {
  BILLING_INTERVALS,
  BILLING_LIMITS,
  BILLING_PAYMENT_SOURCES,
  BILLING_PLAN_PROVIDERS,
  BILLING_SERVICES,
  type BillingInterval,
  type BillingPaymentSource,
  type BillingPlanChoice,
  type BillingPlanProvider,
  type BillingService,
  isBillingDay,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isOneOf } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Semaphore } from "effect";
import { isMissingFileError } from "../../backend/file-errors";
import { PreferenceFileFailure, readPreferenceFile, writePreferenceFile } from "../preference-file";

const logger = createMarionLogger("billing-store");

export const BILLING_FILE = "marion-billing-v1.json";

const MONTH_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])$/u;

export interface SavedPayment {
  id: string;
  service: BillingService;
  date: string;
  amountUsd: number;
  note: string;
  source: BillingPaymentSource;
}

export interface SavedPeriod {
  provider: BillingPlanProvider;
  start: string;
  next: string;
  name: string | null;
  priceUsd: number | null;
  renews: boolean;
}

export interface SavedPlanChoice extends BillingPlanChoice {
  interval: BillingInterval;
  forPlan: string | null;
  since: string | null;
  savedOn: string | null;
  before: SavedPeriod[];
}

export interface PlanReading {
  readAt: string;
  name: string | null;
  priceUsd: number | null;
  interval: BillingInterval;
  firstDate: string | null;
  periodStart: string | null;
  nextDate: string | null;
  exact: boolean;
  renews: boolean;
}

export interface ModalMonth {
  usedUsd: number;
  coveredUsd: number;
  billedUsd: number;
  final: boolean;
}

export interface ColabDay {
  used: number;
  added: number;
}

export interface BillingFile {
  payments: SavedPayment[];
  periods: SavedPeriod[];
  choices: Partial<Record<BillingPlanProvider, SavedPlanChoice>>;
  readings: Partial<Record<BillingPlanProvider, PlanReading>>;
  modal: { readAt: string | null; months: Record<string, ModalMonth> };
  colab: {
    readAt: string | null;
    balanceUnits: number | null;
    unitsPerHour: number | null;
    days: Record<string, ColabDay>;
  };
}

export function emptyBillingFile(): BillingFile {
  return {
    payments: [],
    periods: [],
    choices: {},
    readings: {},
    modal: { readAt: null, months: {} },
    colab: { readAt: null, balanceUnits: null, unitsPerHour: null, days: {} },
  };
}

function money(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= BILLING_LIMITS.amountUsd
    ? value
    : null;
}

function signedMoney(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= BILLING_LIMITS.amountUsd
    ? value
    : null;
}

function text(value: unknown, limit: number): string | null {
  return typeof value === "string" ? value.slice(0, limit) : null;
}

function day(value: unknown): string | null {
  return isBillingDay(value) ? value : null;
}

function instant(value: unknown): string | null {
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
}

function records(value: unknown): DynamicRecord[] {
  return Array.isArray(value) ? value.filter(isDynamicRecord) : [];
}

function entries(value: unknown): [string, DynamicRecord][] {
  if (!isDynamicRecord(value)) return [];
  return Object.entries(value).flatMap(([key, entry]) => (isDynamicRecord(entry) ? [[key, entry]] : []));
}

function perProvider<Value>(
  value: unknown,
  decode: (entry: DynamicRecord) => Value | null,
): Partial<Record<BillingPlanProvider, Value>> {
  const result: Partial<Record<BillingPlanProvider, Value>> = {};
  for (const [key, entry] of entries(value)) {
    const decoded = isOneOf(BILLING_PLAN_PROVIDERS, key) ? decode(entry) : null;
    if (isOneOf(BILLING_PLAN_PROVIDERS, key) && decoded !== null) result[key] = decoded;
  }
  return result;
}

function savedPeriods(value: unknown): SavedPeriod[] {
  return records(value).flatMap((entry): SavedPeriod[] => {
    const start = day(entry.start);
    const next = day(entry.next);
    if (!start || !next || next <= start || !isOneOf(BILLING_PLAN_PROVIDERS, entry.provider)) return [];
    return [
      {
        provider: entry.provider,
        start,
        next,
        name: text(entry.name, BILLING_LIMITS.name),
        priceUsd: money(entry.priceUsd),
        renews: entry.renews !== false,
      },
    ];
  });
}

export function decodeBillingFile(value: unknown): BillingFile | null {
  if (!isDynamicRecord(value) || value.version !== 1) return null;
  const modal = isDynamicRecord(value.modal) ? value.modal : {};
  const colab = isDynamicRecord(value.colab) ? value.colab : {};
  return {
    payments: records(value.payments).flatMap((entry): SavedPayment[] => {
      const amountUsd = signedMoney(entry.amountUsd);
      const id = text(entry.id, BILLING_LIMITS.id);
      const date = day(entry.date);
      if (!id || !date || amountUsd === null || !isOneOf(BILLING_SERVICES, entry.service)) return [];
      const note = text(entry.note, BILLING_LIMITS.note) ?? "";
      const source = isOneOf(BILLING_PAYMENT_SOURCES, entry.source) ? entry.source : "typed";
      return [{ id, service: entry.service, date, amountUsd, note, source }];
    }),
    periods: savedPeriods(value.periods),
    choices: perProvider(value.choices, (entry) => ({
      name: text(entry.name, BILLING_LIMITS.name),
      priceUsd: money(entry.priceUsd),
      interval: isOneOf(BILLING_INTERVALS, entry.interval) ? entry.interval : "month",
      nextDate: day(entry.nextDate),
      forPlan: text(entry.forPlan, BILLING_LIMITS.name),
      since: day(entry.since),
      savedOn: day(entry.savedOn),
      before: savedPeriods(entry.before),
    })),
    readings: perProvider(value.readings, (entry) => {
      const readAt = instant(entry.readAt);
      if (!readAt) return null;
      return {
        readAt,
        name: text(entry.name, BILLING_LIMITS.name),
        priceUsd: money(entry.priceUsd),
        interval: isOneOf(BILLING_INTERVALS, entry.interval) ? entry.interval : "month",
        firstDate: day(entry.firstDate),
        periodStart: day(entry.periodStart),
        nextDate: day(entry.nextDate),
        exact: entry.exact === true,
        renews: entry.renews !== false,
      };
    }),
    modal: {
      readAt: instant(modal.readAt),
      months: Object.fromEntries(
        entries(modal.months).flatMap(([month, entry]) => {
          const usedUsd = money(entry.usedUsd);
          const coveredUsd = money(entry.coveredUsd);
          const billedUsd = money(entry.billedUsd);
          if (!MONTH_PATTERN.test(month) || usedUsd === null || coveredUsd === null || billedUsd === null) return [];
          return [[month, { usedUsd, coveredUsd, billedUsd, final: entry.final === true }]];
        }),
      ),
    },
    colab: {
      readAt: instant(colab.readAt),
      balanceUnits: money(colab.balanceUnits),
      unitsPerHour: money(colab.unitsPerHour),
      days: Object.fromEntries(
        entries(colab.days).flatMap(([date, entry]) => {
          const used = money(entry.used);
          const added = money(entry.added);
          return isBillingDay(date) && used !== null && added !== null ? [[date, { used, added }]] : [];
        }),
      ),
    },
  };
}

export class BillingStore {
  readonly #path: string;
  readonly #writes = Semaphore.makeUnsafe(1);
  #value = emptyBillingFile();

  constructor(path: string) {
    this.#path = path;
  }

  get(): BillingFile {
    return this.#value;
  }

  readonly load = Effect.fn("BillingStore.load")(function* (this: BillingStore) {
    const loaded = yield* readPreferenceFile(this.#path, decodeBillingFile).pipe(
      Effect.catch((failure) =>
        isMissingFileError(failure.cause)
          ? Effect.succeed("missing" as const)
          : failure.cause instanceof SyntaxError
            ? Effect.succeed("missing" as const)
            : Effect.fail(failure),
      ),
    );
    if (loaded === "missing") return;
    if (loaded === null) {
      yield* Effect.promise(() =>
        copyFile(this.#path, `${this.#path}.unreadable`).catch((error: unknown) =>
          logger.warn("Could not keep a copy of the unreadable billing file.", toLogValue(error)),
        ),
      );
      return;
    }
    this.#value = loaded;
  });

  readonly update = Effect.fn("BillingStore.update")(function* (
    this: BillingStore,
    change: (current: BillingFile) => BillingFile,
  ): Effect.fn.Return<void, PreferenceFileFailure> {
    yield* this.#writes.withPermit(
      Effect.uninterruptible(
        Effect.gen({ self: this }, function* () {
          const next = yield* Effect.try({
            try: () => change(this.#value),
            catch: (cause) => new PreferenceFileFailure({ cause }),
          });
          if (next === this.#value) return;
          yield* writePreferenceFile(this.#path, { version: 1, ...next });
          this.#value = next;
        }),
      ),
    );
  });
}
