import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, open, readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  addBillingMonths,
  BILLING_KEY_PROVIDERS,
  BILLING_LIMITS,
  type BillingAddPaymentsInput,
  type BillingBalanceInput,
  type BillingEditPaymentInput,
  type BillingKeyInput,
  type BillingKeyProvider,
  type BillingMailState,
  type BillingOverview,
  type BillingPaymentInput,
  type BillingPlanInput,
  type BillingPlanProvider,
  type BillingReportState,
  type BillingService as BillingServiceName,
  billingDayDistance,
  isFarBillingDate,
} from "@marion/contracts/ipc";
import { isDynamicRecord, isOneOf } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Result, Schema } from "effect";
import { isMissingFileError } from "../../backend/file-errors";
import type { GmailFailure } from "../../backend/gmail/gmail-failure";
import type { GmailMail, GmailSearch } from "../../backend/gmail/gmail-mail";
import { endProcessGroup } from "../process-group";
import { runBillingCommand } from "./billing-command";
import { CostRefused, isAdminKey, readCosts } from "./billing-costs";
import { localDay } from "./billing-days";
import { LIFE_PAYMENT_PREFIX, readLifeAnswer } from "./billing-life";
import {
  BILLING_MAIL_PARSER,
  BILLING_MAIL_QUERIES,
  billingMailId,
  type MailFact,
  readBillingMail,
} from "./billing-mails";
import {
  billingPayments,
  coveringReceipts,
  MAIL_PAYMENT_PREFIX,
  receiptPayments,
  uncoveredPayments,
} from "./billing-payments";
import { readingChange } from "./billing-plans";
import {
  mergeColabDays,
  readChatgptPlan,
  readClaudePlan,
  readColabLog,
  readGooglePlan,
  readMachineUse,
  readModalMonth,
} from "./billing-readers";
import type { BillingFile, BillingStore, MailEdit, ModalMonth, PlanReading, SavedPayment } from "./billing-store";
import { type BillingStates, billingOverview, type MachineUse, planPeriodStarts } from "./billing-summary";

const logger = createMarionLogger("billing");

const MODAL_HISTORY_MONTHS = 12;
const MODAL_READS_AT_ONCE = 2;
const COLAB_LOG_LIMIT = 64 * 1024 * 1024;
const COLAB_FRESH_MS = 5 * 60_000;
const REFRESH_FLOOR_MS = 60_000;
const TYPED_DAYS = 3;
const TYPED_LEAST_SHARE = 0.7;
const TYPED_MOST_SHARE = 1.35;
const RETRY_FLOOR_MS = 5_000;
const SAVED_CHANGES = 200;
const MAIL_PAGE = 1_000;
const FIRST_MAIL_AT = Date.parse("2004-04-01T00:00:00Z");
const SHORTEST_MAIL_WINDOW_MS = 3_600_000;
const MAIL_OVERLAP_MS = 3 * 86_400_000;

class BillingFailure extends Schema.TaggedError<BillingFailure>()("BillingFailure", {
  cause: Schema.Defect(),
}) {}

interface BillingMailPort {
  accounts: () => readonly { id: string; address: string; inboxOnly?: boolean }[];
  search: (input: GmailSearch) => Effect.Effect<GmailMail[], GmailFailure>;
}

interface BillingKeyStore {
  get: (provider: BillingKeyProvider) => string | null;
  set: (provider: BillingKeyProvider, key: string | null) => Promise<void>;
}

interface BillingLifePort {
  isOn: () => boolean;
  read: () => Effect.Effect<unknown, { readonly kind: string }>;
}

export interface BillingServiceOptions {
  store: BillingStore;
  home: string;
  searchPath: () => Promise<readonly string[]>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  accountPlan: (provider: "chatgpt" | "google") => { planType: string | null } | null;
  mail: BillingMailPort;
  life: BillingLifePort;
  keys: BillingKeyStore;
  machineUse: (sinceDay: string, untilDay: string) => Promise<unknown>;
  now?: () => number;
}

interface PlanRead {
  state: "ready" | "signed-out";
  name: string | null;
}

export class BillingService {
  readonly #options: BillingServiceOptions;
  readonly #states: Omit<BillingStates, "mail"> & { mail: { state: BillingMailState } } = {
    plans: { claude: "unread", chatgpt: "unread", google: "unread" },
    reports: { "claude-api": "unread", "openai-api": "unread" },
    mail: { state: "unread" },
    modal: "unread",
    colab: "unread",
    life: "unread",
    value: "unread",
  };
  readonly #running = new Set<ChildProcess>();
  #use: MachineUse | null = null;
  #useDay = "";
  #disposed = false;
  #refreshing: Promise<void> | null = null;
  #refreshedAt = Number.NEGATIVE_INFINITY;
  #useReadAt = Number.NEGATIVE_INFINITY;
  #mailAccounts = "";
  #wasLifeOn = false;
  readonly #keyChanges = new Map<BillingKeyProvider, number>();
  readonly #stop = new AbortController();

  constructor(options: BillingServiceOptions) {
    this.#options = options;
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  #today(): string {
    return localDay(this.#now());
  }

  dispose(): void {
    this.#disposed = true;
    this.#stop.abort();
    for (const child of this.#running) endProcessGroup(child, 0);
  }

  #refreshFloor(): number {
    const { plans, reports, modal, colab, life, mail } = this.#states;
    const states = [...Object.values(plans), ...Object.values(reports), modal, colab, life, mail.state];
    return states.some((state) => isOneOf(["failed", "signed-out", "refused", "needs-update"], state))
      ? RETRY_FLOOR_MS
      : REFRESH_FLOOR_MS;
  }

  read(): BillingOverview {
    const today = this.#today();
    const use = this.#useDay === today ? this.#use : null;
    const value = use === null && this.#states.value !== "failed" ? "unread" : this.#states.value;
    return billingOverview(
      this.#file(),
      {
        ...this.#states,
        value,
        life: this.#options.life.isOn() ? this.#states.life : "not-set-up",
        mail: this.#mailState(),
        reports: this.#reportStates(),
      },
      use,
      today,
    );
  }

  #file(): BillingFile {
    const file = this.#options.store.get();
    return file.life === null || this.#options.life.isOn() ? file : { ...file, life: null };
  }

  #mailState(): BillingStates["mail"] {
    const { mailCursors } = this.#options.store.get();
    const known = this.#options.mail.accounts();
    const accounts = known.map((account) => account.address);
    if (known.length === 0) return { state: "not-set-up", accounts, inboxOnly: false, missed: false, readAt: null };
    const readAts = known.flatMap((account) => mailCursors[account.id]?.at ?? []).sort();
    const isRead = readAts.length === known.length;
    const { state } = this.#states.mail;
    return {
      state: state === "ready" && !isRead ? "unread" : state,
      accounts,
      inboxOnly: known.some((account) => mailCursors[account.id]?.inboxOnly),
      missed: known.some((account) => mailCursors[account.id]?.missed),
      readAt: isRead ? (readAts[0] ?? null) : null,
    };
  }

  #reportStates(): BillingStates["reports"] {
    const state = (provider: BillingKeyProvider): BillingReportState =>
      this.#options.keys.get(provider) === null ? "no-key" : this.#states.reports[provider];
    return { "claude-api": state("claude-api"), "openai-api": state("openai-api") };
  }

  readonly overview = Effect.fn("Billing.overview")(function* (this: BillingService, refresh: boolean) {
    if (refresh) yield* this.refresh();
    return this.read();
  });

  readonly refresh = Effect.fn("Billing.refresh")(function* (this: BillingService) {
    if (this.#refreshing === null && this.#isRefreshDue()) {
      this.#refreshing = this.#refreshAll().finally(() => {
        this.#refreshing = null;
      });
    }
    const refreshing = this.#refreshing;
    yield* Effect.tryPromise({
      try: async () => {
        await refreshing;
        if (this.#hasPassed(this.#useReadAt, REFRESH_FLOOR_MS)) await this.#refreshUse();
      },
      catch: (cause) => new BillingFailure({ cause }),
    });
  });

  #hasPassed(since: number, wait: number): boolean {
    const passed = this.#now() - since;
    return passed < 0 || passed >= wait;
  }

  #mailAccountIds(): string {
    return this.#options.mail
      .accounts()
      .map((account) => account.id)
      .sort()
      .join(" ");
  }

  #isRefreshDue(): boolean {
    return (
      !this.#disposed &&
      (this.#mailAccountIds() !== this.#mailAccounts ||
        this.#options.life.isOn() !== this.#wasLifeOn ||
        this.#hasPassed(this.#refreshedAt, this.#refreshFloor()))
    );
  }

  async #refreshAll(): Promise<void> {
    this.#mailAccounts = this.#mailAccountIds();
    this.#wasLifeOn = this.#options.life.isOn();
    await Promise.all([
      this.#refreshPlan("claude", () => this.#readClaude()),
      this.#refreshPlan("chatgpt", async () => this.#readAccount("chatgpt", readChatgptPlan)),
      this.#refreshPlan("google", async () => this.#readAccount("google", readGooglePlan)),
      this.#refreshMails(),
      this.#refreshLife(),
      ...BILLING_KEY_PROVIDERS.map((provider) => this.#refreshCosts(provider)),
      this.#refreshModal(),
      this.#refreshColab(),
    ]);
    this.#refreshedAt = this.#now();
  }

  async #refreshPlan(provider: BillingPlanProvider, read: () => Promise<PlanRead>): Promise<void> {
    try {
      const { state, name } = await read();
      if (name !== null) await this.#savePlanName(provider, name);
      this.#states.plans[provider] = state;
    } catch (error) {
      logger.warn(`Could not read the ${provider} plan.`, toLogValue(error));
      this.#states.plans[provider] = "failed";
    }
  }

  #savePlanName(provider: BillingPlanProvider, name: string): Promise<void> {
    return this.#save((file) => {
      const before = file.readings[provider];
      const change = readingChange(file, provider, name, this.#today());
      const isRenamed = before != null && before.name !== null && before.name !== name;
      const reading: PlanReading = {
        readAt: this.#readAt(),
        name,
        nameSince: isRenamed ? this.#today() : (before?.nameSince ?? null),
        dates: change === null ? (before?.dates ?? null) : null,
      };
      return {
        ...file,
        changes: change === null ? file.changes : [...file.changes, change].slice(-SAVED_CHANGES),
        readings: { ...file.readings, [provider]: reading },
      };
    });
  }

  async #readClaude(): Promise<PlanRead> {
    const text = await readOptional(join(this.#options.home, ".claude.json"));
    const name = text === null ? null : readJson(text, readClaudePlan);
    return { state: name === null ? "signed-out" : "ready", name };
  }

  #readAccount(provider: "chatgpt" | "google", read: (planType: string | null) => string | null): PlanRead {
    const account = this.#options.accountPlan(provider);
    return account === null ? { state: "signed-out", name: null } : { state: "ready", name: read(account.planType) };
  }

  async #refreshLife(): Promise<void> {
    try {
      if (!this.#options.life.isOn()) {
        this.#states.life = "unread";
        await this.#save((file) => (file.life === null ? file : { ...file, life: null }));
        return;
      }
      const read = await Effect.runPromise(Effect.result(this.#options.life.read()), { signal: this.#stop.signal });
      if (Result.isFailure(read)) {
        const { kind } = read.failure;
        logger.warn("Could not read the AI payments in Marion Life.", { kind });
        this.#states.life = kind === "missing-tool" ? "needs-update" : kind === "refused" ? "refused" : "failed";
        return;
      }
      const answer = read.success;
      if (!isDynamicRecord(answer) || readLifeAnswer(answer) === null)
        throw new Error("The answer of Marion Life has no payments.");
      const readAt = this.#readAt();
      await this.#save((file) => (this.#options.life.isOn() ? { ...file, life: { readAt, answer } } : file));
      this.#states.life = "ready";
    } catch (error) {
      logger.warn("Could not read the AI payments in Marion Life.", toLogValue(error));
      this.#states.life = "failed";
    }
  }

  async #refreshMails(): Promise<void> {
    const accounts = this.#options.mail.accounts();
    const states = await Promise.all(accounts.map((account) => this.#refreshMailbox(account.id)));
    const worst = (["refused", "failed"] as const).find((state) => states.includes(state));
    this.#states.mail.state = worst ?? "ready";
  }

  async #refreshMailbox(accountId: string): Promise<BillingMailState> {
    const startedAt = this.#readAt();
    const cursor = this.#options.store.get().mailCursors[accountId];
    const isComplete = cursor?.parser === BILLING_MAIL_PARSER && !cursor.inboxOnly && !cursor.missed;
    const since = isComplete ? Date.parse(cursor.at) - MAIL_OVERLAP_MS : null;
    let inboxOnly = false;
    let missed = false;
    const onMissed = () => {
      missed = true;
    };
    try {
      const seen = new Map<string, MailFact | null>();
      for (const query of BILLING_MAIL_QUERIES) {
        for (const mail of await this.#searchMails({ accountId, query, onMissed }, since)) {
          const id = billingMailId(mail);
          seen.set(id, clearerFact(seen.get(id) ?? null, readBillingMail(mail)));
        }
        inboxOnly ||= this.#options.mail.accounts().some((account) => account.id === accountId && account.inboxOnly);
      }
      await this.#save((file) => ({
        ...file,
        mails: withMails(file.mails, accountId, seen),
        mailCursors: {
          ...file.mailCursors,
          [accountId]: { at: startedAt, inboxOnly, missed, parser: BILLING_MAIL_PARSER },
        },
      }));
      return "ready";
    } catch (error) {
      logger.warn("Could not read the receipts of a Gmail account.", toLogValue(error));
      return isRefusedMailbox(error) ? "refused" : "failed";
    }
  }

  async #searchMails(wanted: Omit<GmailSearch, "limit">, since: number | null): Promise<GmailMail[]> {
    const search = async (range: string) => {
      let missed = 0;
      const onMissed = (mails: number) => {
        missed += mails;
        wanted.onMissed?.(mails);
      };
      const input = { ...wanted, query: `${wanted.query}${range}`, limit: MAIL_PAGE, onMissed };
      const mails = await Effect.runPromise(this.#options.mail.search(input), { signal: this.#stop.signal });
      return { mails, isLastPage: mails.length + missed < MAIL_PAGE };
    };
    const seconds = (at: number) => Math.floor(at / 1000);
    const found = await search(since === null ? "" : ` after:${seconds(since)}`);
    if (found.isLastPage) return found.mails;
    const searchWindow = async (from: number, to: number): Promise<GmailMail[]> => {
      const { mails, isLastPage } = await search(` after:${seconds(from) - 1} before:${seconds(to) + 1}`);
      if (isLastPage) return mails;
      if (to - from <= SHORTEST_MAIL_WINDOW_MS) throw new Error("The mailbox has too many billing mails to read.");
      const middle = from + Math.floor((to - from) / 2);
      return [...(await searchWindow(from, middle)), ...(await searchWindow(middle, to))];
    };
    return searchWindow(since ?? FIRST_MAIL_AT, this.#now() + 86_400_000);
  }

  readonly #fetch: BillingServiceOptions["fetch"] = (url, init) =>
    this.#options.fetch(url, {
      ...init,
      signal: AbortSignal.any([this.#stop.signal, ...(init.signal ? [init.signal] : [])]),
    });

  #keyChange(provider: BillingKeyProvider): number {
    return this.#keyChanges.get(provider) ?? 0;
  }

  #markKeyChange(provider: BillingKeyProvider): void {
    this.#keyChanges.set(provider, this.#keyChange(provider) + 1);
  }

  async #refreshCosts(provider: BillingKeyProvider): Promise<void> {
    const key = this.#options.keys.get(provider);
    if (key === null) return;
    const change = this.#keyChange(provider);
    const isCurrent = () => this.#keyChange(provider) === change;
    try {
      const known = this.#options.store.get().reports[provider];
      const report = await readCosts(provider, key, known, this.#now(), this.#fetch);
      await this.#save((file) =>
        isCurrent() && report !== null ? { ...file, reports: { ...file.reports, [provider]: report } } : file,
      );
      if (isCurrent()) this.#states.reports[provider] = report === null ? "no-data" : "ready";
    } catch (error) {
      logger.warn(`Could not read the ${provider} costs.`, toLogValue(error));
      if (isCurrent()) this.#states.reports[provider] = error instanceof CostRefused ? "refused" : "failed";
    }
  }

  async #refreshModal(): Promise<void> {
    try {
      if ((await readOptional(join(this.#options.home, ".modal.toml"))) === null) {
        this.#states.modal = "not-set-up";
        return;
      }
      const modal = await this.#findCommand("modal");
      const uvx = modal ? null : await this.#findCommand("uvx");
      if (!modal && !uvx) {
        this.#states.modal = "not-set-up";
        return;
      }
      const run = (month: string) => {
        const args = ["billing", "summary", "--for", month, "--json"];
        return modal ? this.#run(modal, args) : this.#run(uvx ?? "", ["modal", ...args]);
      };
      const thisMonth = this.#today().slice(0, 7);
      const saved = this.#options.store.get().modal.months;
      const wanted = Array.from({ length: MODAL_HISTORY_MONTHS }, (_, back) =>
        addBillingMonths(`${thisMonth}-01`, -back).slice(0, 7),
      ).filter((month) => saved[month]?.final !== true);
      const months: Record<string, ModalMonth> = {};
      const missed: string[] = [];
      const [current = thisMonth, ...older] = wanted;
      const read = async (month: string) => {
        const result = readModalMonth(await run(month), this.#modalMonthIsFinal(month));
        if (!result) throw new Error("The Modal billing answer has no amounts.");
        months[month] = result;
      };
      await read(current);
      for (let start = 0; start < older.length; start += MODAL_READS_AT_ONCE) {
        await Promise.all(
          older.slice(start, start + MODAL_READS_AT_ONCE).map((month) =>
            read(month).catch(() => {
              missed.push(month);
            }),
          ),
        );
      }
      if (missed.length > 0)
        logger.warn("Could not read the Modal costs of some months.", { months: missed.join(", ") });
      const readAt = this.#readAt();
      await this.#save((file) => ({ ...file, modal: { readAt, months: { ...file.modal.months, ...months } } }));
      this.#states.modal = "ready";
    } catch (error) {
      logger.warn("Could not read the Modal costs.", toLogValue(error));
      this.#states.modal = "failed";
    }
  }

  #modalMonthIsFinal(month: string): boolean {
    const settled = Date.parse(`${addBillingMonths(`${month}-01`, 1)}T00:00:00Z`) + 3 * 86_400_000;
    return this.#now() >= settled;
  }

  async #refreshColab(): Promise<void> {
    try {
      const log = join(this.#options.home, ".config", "colab-cli", "colab.log");
      let history = readColabLog((await readTail(log, COLAB_LOG_LIMIT)) ?? "");
      if (history.at === null || this.#now() - history.at > COLAB_FRESH_MS) {
        const colab = await this.#findCommand("colab");
        if (!colab && history.at === null) {
          this.#states.colab = "not-set-up";
          return;
        }
        if (colab) {
          await this.#run(colab, ["usage"]);
          history = readColabLog((await readTail(log, COLAB_LOG_LIMIT)) ?? "");
        }
      }
      if (history.at === null) throw new Error("The Colab answer has no balance.");
      const readAt = new Date(history.at).toISOString();
      await this.#save((file) => ({
        ...file,
        colab: {
          readAt,
          balanceUnits: history.balanceUnits,
          unitsPerHour: history.unitsPerHour,
          days: mergeColabDays(file.colab.days, history.days),
        },
      }));
      this.#states.colab = "ready";
    } catch (error) {
      logger.warn("Could not read the Colab units.", toLogValue(error));
      this.#states.colab = "failed";
    }
  }

  #firstUseDay(): string {
    const today = this.#today();
    return [`${today.slice(0, 7)}-01`, ...planPeriodStarts(this.#file(), today)].sort()[0] ?? today;
  }

  async #refreshUse(): Promise<void> {
    const today = this.#today();
    const since = this.#firstUseDay();
    try {
      const use = readMachineUse(await this.#options.machineUse(since, today), since);
      if (!use) throw new Error("The usage answer has no days.");
      this.#use = use;
      this.#useDay = today;
      this.#useReadAt = this.#now();
      this.#states.value = use.readProviders.length === 0 && use.missingProviders.length > 0 ? "not-allowed" : "ready";
    } catch (error) {
      logger.warn("Could not read the value of the plan use.", toLogValue(error));
      this.#states.value = "failed";
    }
  }

  async #findCommand(name: string): Promise<string | null> {
    const folders = [
      ...(await this.#options.searchPath()),
      join(this.#options.home, ".local", "bin"),
      "/opt/homebrew/bin",
      "/usr/local/bin",
    ];
    for (const folder of new Set(folders.filter(isAbsolute))) {
      const path = join(folder, name);
      try {
        await access(path, constants.X_OK);
        if ((await stat(path)).isFile()) return path;
      } catch {}
    }
    return null;
  }

  async #run(command: string, args: readonly string[]): Promise<string> {
    const path = [...(await this.#options.searchPath()), "/usr/bin", "/bin"].filter(isAbsolute).join(":");
    if (this.#disposed) throw new Error("The billing service has stopped.");
    return runBillingCommand({
      command,
      args,
      cwd: this.#options.home,
      env: { HOME: this.#options.home, PATH: path, LANG: "en_US.UTF-8", NO_COLOR: "1", TERM: "dumb" },
      running: this.#running,
    });
  }

  #readAt(): string {
    return new Date(this.#now()).toISOString();
  }

  #save(change: Parameters<BillingStore["update"]>[0]): Promise<void> {
    return Effect.runPromise(this.#options.store.update(change));
  }

  #refuseFuture(date: string): void {
    if (date > this.#today()) throw new Error(sourceText("error.billing.futureDate"));
  }

  readonly savePlan = Effect.fn("Billing.savePlan")(function* (this: BillingService, input: BillingPlanInput) {
    const { provider, ...choice } = input;
    const { nextDate, interval } = choice;
    if (nextDate !== null && isFarBillingDate(nextDate, interval, this.#today()))
      return yield* Effect.fail(new BillingFailure({ cause: new Error(sourceText("error.billing.farDate")) }));
    yield* this.#options.store.update((file) => {
      const { [provider]: _previous, ...others } = file.choices;
      const isEmpty =
        choice.name === null && choice.priceUsd === null && choice.nextDate === null && choice.interval === "month";
      const saved = { ...choice, forPlan: file.readings[provider]?.name ?? null, savedOn: this.#today() };
      return { ...file, choices: isEmpty ? others : { ...others, [provider]: saved } };
    });
    if (this.#use && this.#firstUseDay() < this.#use.since) this.#useReadAt = Number.NEGATIVE_INFINITY;
    return this.read();
  });

  readonly addPayments = Effect.fn("Billing.addPayments")(function* (
    this: BillingService,
    input: BillingAddPaymentsInput,
  ) {
    yield* this.#options.store.update((file) => {
      for (const payment of input.payments) this.#refuseFuture(payment.date);
      const { mailId, service } = input;
      const [payment] = input.payments;
      if (mailId === undefined || payment === undefined) return withPayments(file, input);
      if (!file.mails.some((mail) => mail.id === mailId)) throw new Error(sourceText("error.billing.paymentGone"));
      return withMailEdits(file, [mailId], { kind: "payment", service, ...payment });
    });
    return this.read();
  });

  readonly editPayment = Effect.fn("Billing.editPayment")(function* (
    this: BillingService,
    input: BillingEditPaymentInput,
  ) {
    yield* this.#options.store.update((file) => {
      this.#refuseFuture(input.date);
      const { id, service, date, amountUsd, note } = input;
      if (id.startsWith(LIFE_PAYMENT_PREFIX))
        return withLifeEdit(file, id, { kind: "payment", service, date, amountUsd, note }, this.#today());
      if (id.startsWith(MAIL_PAYMENT_PREFIX))
        return withReceiptEdit(file, id, { kind: "payment", service, date, amountUsd, note });
      if (!file.payments.some((payment) => payment.id === id)) throw new Error(sourceText("error.billing.paymentGone"));
      return {
        ...file,
        payments: file.payments.map((payment) =>
          payment.id === id ? { ...payment, service, date, amountUsd, note } : payment,
        ),
      };
    });
    return this.read();
  });

  readonly removePayment = Effect.fn("Billing.removePayment")(function* (this: BillingService, id: string) {
    yield* this.#options.store.update((file) => {
      if (id.startsWith(LIFE_PAYMENT_PREFIX)) return withLifeEdit(file, id, { kind: "removed" }, this.#today());
      if (id.startsWith(MAIL_PAYMENT_PREFIX)) return withReceiptEdit(file, id, { kind: "removed" });
      return file.payments.some((payment) => payment.id === id)
        ? { ...file, payments: file.payments.filter((payment) => payment.id !== id) }
        : file;
    });
    return this.read();
  });

  readonly ignoreMail = Effect.fn("Billing.ignoreMail")(function* (this: BillingService, id: string) {
    yield* this.#options.store.update((file) =>
      file.mails.some((mail) => mail.id === id) ? withMailEdits(file, [id], { kind: "removed" }) : file,
    );
    return this.read();
  });

  readonly saveKey = Effect.fn("Billing.saveKey")(function* (this: BillingService, input: BillingKeyInput) {
    const { provider, key } = input;
    yield* Effect.tryPromise({
      try: async () => {
        if (key === null) {
          await this.#options.keys.set(provider, null);
          this.#markKeyChange(provider);
          return;
        }
        if (!isAdminKey(provider, key)) throw new Error(sourceText(NOT_ADMIN_KEY[provider]));
        const report = await readCosts(provider, key, undefined, this.#now(), this.#fetch).catch((error: unknown) => {
          logger.warn(`Could not use the new ${provider} key.`, toLogValue(error));
          throw new Error(
            sourceText(error instanceof CostRefused ? "error.billing.keyRefused" : "error.billing.keyNotChecked"),
          );
        });
        this.#markKeyChange(provider);
        await this.#options.keys.set(provider, key);
        await this.#save((file) => {
          const { [provider]: _previous, ...others } = file.reports;
          return { ...file, reports: report === null ? others : { ...others, [provider]: report } };
        });
        this.#markKeyChange(provider);
        this.#states.reports[provider] = report === null ? "no-data" : "ready";
      },
      catch: (cause) => new BillingFailure({ cause }),
    });
    return this.read();
  });

  readonly saveBalance = Effect.fn("Billing.saveBalance")(function* (this: BillingService, input: BillingBalanceInput) {
    const { provider, balanceUsd } = input;
    yield* this.#options.store.update((file) => {
      const { [provider]: _previous, ...others } = file.balances;
      const at = this.#readAt();
      const report = provider === "gemini-api" ? undefined : file.reports[provider];
      const dayUsd = report?.days[at.slice(0, 10)] ?? null;
      return {
        ...file,
        balances:
          balanceUsd === null ? others : { ...others, [provider]: { usd: balanceUsd, dayUsd, on: this.#today(), at } },
      };
    });
    return this.read();
  });

  readonly setAgents = Effect.fn("Billing.setAgents")(function* (this: BillingService, agentIds: readonly string[]) {
    yield* this.#options.store.update((file) => ({ ...file, agentIds: [...agentIds] }));
    return this.read();
  });

  readonly allowAgent = Effect.fn("Billing.allowAgent")(function* (this: BillingService, agentId: string) {
    yield* this.#options.store.update((file) =>
      file.agentIds.includes(agentId) ? file : { ...file, agentIds: [...file.agentIds, agentId] },
    );
  });

  isAgentAllowed(agentId: string): boolean {
    return this.#options.store.get().agentIds.includes(agentId);
  }
}

function withLifeEdit(file: BillingFile, id: string, edit: MailEdit, today: string): BillingFile {
  if (!billingPayments(file, today).some((payment) => payment.id === id))
    throw new Error(sourceText("error.billing.paymentGone"));
  return { ...file, lifeEdits: { ...file.lifeEdits, [id]: edit } };
}

const NOT_ADMIN_KEY = {
  "claude-api": "error.billing.notClaudeAdminKey",
  "openai-api": "error.billing.notOpenaiAdminKey",
} as const;

function clarity(fact: MailFact | null): 0 | 1 | 2 | 3 {
  if (fact === null) return 0;
  if (fact.kind !== "problem") return 3;
  return fact.problem === "sender" ? 1 : 2;
}

function clearerFact(known: MailFact | null, next: MailFact | null): MailFact | null {
  return clarity(next) > clarity(known) ? next : known;
}

function withMails(
  mails: readonly MailFact[],
  accountId: string,
  seen: ReadonlyMap<string, MailFact | null>,
): MailFact[] {
  const others = new Map(mails.filter((mail) => mail.accountId !== accountId).map((mail) => [mail.id, mail]));
  const isReplaced = (mail: MailFact) => clarity(seen.get(mail.id) ?? null) > clarity(mail);
  return [
    ...mails.filter((mail) => (mail.accountId === accountId ? !seen.has(mail.id) : !isReplaced(mail))),
    ...[...seen.values()].filter((fact) => fact !== null && clarity(fact) > clarity(others.get(fact.id) ?? null)),
  ].filter((mail) => mail !== null);
}

function isRefusedMailbox(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "reason" in error &&
    isOneOf(["refused", "no-password"], error.reason)
  );
}

function withReceiptEdit(file: BillingFile, paymentId: string, edit: MailEdit): BillingFile {
  const id = paymentId.slice(MAIL_PAYMENT_PREFIX.length);
  const receipts = receiptPayments(file);
  const receipt = receipts.find((entry) => entry.id === id);
  if (!receipt) throw new Error(sourceText("error.billing.paymentGone"));
  const covering = coveringReceipts(file.payments, receipts);
  return {
    ...withMailEdits(file, receipt.mailIds, edit),
    payments: file.payments.filter((own) => covering.get(own) !== receipt),
  };
}

function withMailEdits(file: BillingFile, ids: readonly string[], edit: MailEdit): BillingFile {
  const [first, ...copies] = ids;
  if (first === undefined) return file;
  const removed = copies.map((id): [string, MailEdit] => [id, { kind: "removed" }]);
  return { ...file, mailEdits: { ...file.mailEdits, [first]: edit, ...Object.fromEntries(removed) } };
}

function withPayments(file: BillingFile, { service, source, payments }: BillingAddPaymentsInput): BillingFile {
  const left = file.payments.filter((entry) => entry.service === service);
  const added = payments.filter((payment) => {
    const same = left.findIndex((entry) => entry.date === payment.date && entry.amountUsd === payment.amountUsd);
    if (source !== "pasted" || same === -1) return true;
    left.splice(same, 1);
    return false;
  });
  if (added.length === 0) return file;
  const next = [...file.payments];
  for (const payment of added) {
    const typed = source === "pasted" ? typedPaymentOf(left, payment) : undefined;
    if (typed) {
      left.splice(left.indexOf(typed), 1);
      next[next.indexOf(typed)] = { ...typed, date: payment.date, amountUsd: payment.amountUsd, source };
    } else next.push(source === "typed" ? typedPayment(file, next, service, payment) : newPayment(service, payment));
  }
  if (next.length > BILLING_LIMITS.payments) throw new Error(sourceText("error.billing.tooManyPayments"));
  return { ...file, payments: next };
}

function newPayment(service: BillingServiceName, payment: BillingPaymentInput): SavedPayment {
  return { id: randomUUID(), service, ...payment, source: "pasted", separate: false };
}

function typedPayment(
  file: BillingFile,
  saved: readonly SavedPayment[],
  service: BillingServiceName,
  payment: BillingPaymentInput,
): SavedPayment {
  const own: SavedPayment = { ...newPayment(service, payment), source: "typed" };
  const shown = uncoveredPayments([...saved, own], receiptPayments(file));
  return { ...own, separate: !shown.includes(own) };
}

function typedPaymentOf(saved: readonly SavedPayment[], payment: BillingPaymentInput): SavedPayment | undefined {
  return saved
    .filter(
      (entry) =>
        entry.source === "typed" &&
        entry.service !== "other" &&
        entry.amountUsd > 0 &&
        payment.amountUsd >= entry.amountUsd * TYPED_LEAST_SHARE &&
        payment.amountUsd <= entry.amountUsd * TYPED_MOST_SHARE &&
        billingDayDistance(entry.date, payment.date) <= TYPED_DAYS,
    )
    .toSorted((a, b) => billingDayDistance(a.date, payment.date) - billingDayDistance(b.date, payment.date))[0];
}

function readJson<Value>(text: string, read: (value: unknown) => Value | null): Value | null {
  try {
    return read(JSON.parse(text));
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
}

async function readTail(path: string, limit: number): Promise<string | null> {
  try {
    const file = await open(path, "r");
    try {
      const { size } = await file.stat();
      const length = Math.min(size, limit);
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, size - length);
      return buffer.toString("utf8", 0, bytesRead);
    } finally {
      await file.close();
    }
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
}
