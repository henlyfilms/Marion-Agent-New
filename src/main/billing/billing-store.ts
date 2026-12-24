import { copyFile } from "node:fs/promises";
import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  BILLING_API_PROVIDERS,
  BILLING_CHANGE_KINDS,
  BILLING_INTERVALS,
  BILLING_KEY_PROVIDERS,
  BILLING_LIMITS,
  BILLING_MAIL_PROBLEMS,
  BILLING_PLAN_PROVIDERS,
  BILLING_SERVICES,
  type BillingApiProvider,
  type BillingInterval,
  type BillingKeyProvider,
  type BillingPlanChange,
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
import { localDay } from "./billing-days";
import { type LifeReading, readLifeAnswer } from "./billing-life";
import type { MailFact } from "./billing-mails";

const logger = createMarionLogger("billing-store");

export const BILLING_FILE = "marion-billing-v1.json";

const MONTH_PATTERN = /^\d{4}-(?:0[1-9]|1[0-2])$/u;

export interface SavedPayment {
  id: string;
  service: BillingService;
  date: string;
  amountUsd: number;
  note: string;
  source: "typed" | "pasted";
  separate: boolean;
}

interface SavedPlanChoice extends BillingPlanChoice {
  interval: BillingInterval;
  forPlan: string | null;
  savedOn: string | null;
}

interface PlanDates {
  readOn: string;
  start: string | null;
  next: string;
  renews: boolean;
}

export interface PlanReading {
  readAt: string;
  name: string | null;
  nameSince?: string | null;
  dates: PlanDates | null;
}

export type MailEdit =
  | { kind: "removed" }
  | { kind: "payment"; service: BillingService; date: string; amountUsd: number; note: string };

interface MailCursor {
  at: string;
  inboxOnly: boolean;
  missed: boolean;
  parser: number;
}

export interface CostReport {
  readAt: string;
  since: string;
  days: Record<string, number>;
}

export interface TypedBalance {
  usd: number;
  dayUsd: number | null;
  on: string;
  at: string;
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
  mails: MailFact[];
  mailEdits: Record<string, MailEdit>;
  lifeEdits: Record<string, MailEdit>;
  mailCursors: Record<string, MailCursor>;
  changes: BillingPlanChange[];
  reports: Partial<Record<BillingKeyProvider, CostReport>>;
  balances: Partial<Record<BillingApiProvider, TypedBalance>>;
  agentIds: string[];
  choices: Partial<Record<BillingPlanProvider, SavedPlanChoice>>;
  readings: Partial<Record<BillingPlanProvider, PlanReading>>;
  life: LifeReading | null;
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
    mails: [],
    mailEdits: {},
    lifeEdits: {},
    mailCursors: {},
    changes: [],
    reports: {},
    balances: {},
    agentIds: [],
    choices: {},
    readings: {},
    life: null,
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

function perKey<const Key extends string, Value>(
  keys: readonly Key[],
  value: unknown,
  decode: (entry: DynamicRecord) => Value | null,
): Partial<Record<Key, Value>> {
  const result: Partial<Record<Key, Value>> = {};
  for (const [key, entry] of entries(value)) {
    if (!isOneOf(keys, key)) continue;
    const decoded = decode(entry);
    if (decoded !== null) result[key] = decoded;
  }
  return result;
}

const MAIL_KINDS = ["payment", "refund", "cancelled", "resumed", "problem"] as const;
const MAIL_REFERENCES = 8;

function mailFact(entry: DynamicRecord): MailFact[] {
  const id = text(entry.id, BILLING_LIMITS.id);
  const at = instant(entry.at);
  const date = day(entry.date);
  if (!id || !at || !date || !isOneOf(MAIL_KINDS, entry.kind)) return [];
  return [
    {
      id,
      accountId: text(entry.accountId, BILLING_LIMITS.id) ?? "",
      account: text(entry.account, BILLING_LIMITS.address) ?? "",
      from: text(entry.from, BILLING_LIMITS.address) ?? "",
      subject: text(entry.subject, BILLING_LIMITS.subject) ?? "",
      at,
      kind: entry.kind,
      problem: isOneOf(BILLING_MAIL_PROBLEMS, entry.problem) ? entry.problem : null,
      service: isOneOf(BILLING_SERVICES, entry.service) ? entry.service : null,
      date,
      amountUsd: signedMoney(entry.amountUsd),
      taxUsd: money(entry.taxUsd),
      priceUsd: money(entry.priceUsd),
      references: Array.isArray(entry.references)
        ? entry.references.flatMap((value) => text(value, BILLING_LIMITS.id) ?? []).slice(0, MAIL_REFERENCES)
        : [],
      plan: text(entry.plan, BILLING_LIMITS.name),
      interval: isOneOf(BILLING_INTERVALS, entry.interval) ? entry.interval : null,
      periodStart: day(entry.periodStart),
      nextDate: day(entry.nextDate),
      full: entry.full === true,
    },
  ];
}

function mailEdit(entry: DynamicRecord): MailEdit | null {
  if (entry.kind === "removed") return { kind: "removed" };
  const date = day(entry.date);
  const amountUsd = signedMoney(entry.amountUsd);
  if (!date || amountUsd === null || !isOneOf(BILLING_SERVICES, entry.service)) return null;
  return {
    kind: "payment",
    service: entry.service,
    date,
    amountUsd,
    note: text(entry.note, BILLING_LIMITS.note) ?? "",
  };
}

function planDates(entry: DynamicRecord, readAt: string): PlanDates | null {
  const saved = isDynamicRecord(entry.dates) ? entry.dates : null;
  const next = day(saved?.next ?? (entry.exact === true ? entry.nextDate : null));
  if (next === null) return null;
  return {
    readOn: day(saved?.readOn) ?? localDay(Date.parse(readAt)),
    start: day(saved ? saved.start : entry.periodStart),
    next,
    renews: (saved ?? entry).renews !== false,
  };
}

function lifeReading(value: unknown): LifeReading | null {
  if (!isDynamicRecord(value) || !isDynamicRecord(value.answer)) return null;
  const readAt = instant(value.readAt);
  return readAt === null || readLifeAnswer(value.answer) === null ? null : { readAt, answer: value.answer };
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
      const source = entry.source === "pasted" ? "pasted" : "typed";
      return [{ id, service: entry.service, date, amountUsd, note, source, separate: entry.separate === true }];
    }),
    mails: records(value.mails).flatMap(mailFact),
    lifeEdits: Object.fromEntries(
      entries(value.lifeEdits).flatMap(([id, entry]) => {
        const edit = mailEdit(entry);
        return id.length > INPUT_LIMITS.identifier || edit === null ? [] : [[id, edit]];
      }),
    ),
    mailEdits: Object.fromEntries(
      entries(value.mailEdits).flatMap(([id, entry]) => {
        const edit = mailEdit(entry);
        return edit ? [[id, edit]] : [];
      }),
    ),
    mailCursors: Object.fromEntries(
      entries(value.mailCursors).flatMap(([id, entry]) => {
        const at = instant(entry.at);
        return at && typeof entry.parser === "number"
          ? [[id, { at, inboxOnly: entry.inboxOnly === true, missed: entry.missed === true, parser: entry.parser }]]
          : [];
      }),
    ),
    changes: records(value.changes).flatMap((entry): BillingPlanChange[] => {
      const date = day(entry.date);
      if (!date || !isOneOf(BILLING_PLAN_PROVIDERS, entry.provider) || !isOneOf(BILLING_CHANGE_KINDS, entry.change))
        return [];
      return [
        {
          kind: "changed",
          provider: entry.provider,
          date,
          change: entry.change,
          from: text(entry.from, BILLING_LIMITS.name),
          to: text(entry.to, BILLING_LIMITS.name),
        },
      ];
    }),
    reports: perKey(BILLING_KEY_PROVIDERS, value.reports, (entry) => {
      const readAt = instant(entry.readAt);
      const since = day(entry.since);
      if (!readAt || !since || !isDynamicRecord(entry.days)) return null;
      const days = Object.entries(entry.days).flatMap(([date, usd]): [string, number][] => {
        const amount = signedMoney(usd);
        return isBillingDay(date) && amount !== null ? [[date, amount]] : [];
      });
      return { readAt, since, days: Object.fromEntries(days) };
    }),
    balances: perKey(BILLING_API_PROVIDERS, value.balances, (entry) => {
      const usd = money(entry.usd);
      const on = day(entry.on);
      const at = instant(entry.at);
      return usd === null || on === null || at === null ? null : { usd, dayUsd: signedMoney(entry.dayUsd), on, at };
    }),
    agentIds: Array.isArray(value.agentIds)
      ? value.agentIds.flatMap((id) => text(id, INPUT_LIMITS.identifier) ?? []).slice(0, BILLING_LIMITS.agents)
      : [],
    choices: perKey(BILLING_PLAN_PROVIDERS, value.choices, (entry) => ({
      name: text(entry.name, BILLING_LIMITS.name),
      priceUsd: money(entry.priceUsd),
      interval: isOneOf(BILLING_INTERVALS, entry.interval) ? entry.interval : "month",
      nextDate: day(entry.nextDate),
      forPlan: text(entry.forPlan, BILLING_LIMITS.name),
      savedOn: day(entry.savedOn),
    })),
    readings: perKey(BILLING_PLAN_PROVIDERS, value.readings, (entry) => {
      const readAt = instant(entry.readAt);
      if (!readAt) return null;
      return {
        readAt,
        name: text(entry.name, BILLING_LIMITS.name),
        nameSince: day(entry.nameSince),
        dates: planDates(entry, readAt),
      };
    }),
    life: lifeReading(value.life),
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
