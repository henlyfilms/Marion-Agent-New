import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { access, open, readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import {
  addBillingMonths,
  BILLING_LIMITS,
  type BillingAddPaymentsInput,
  type BillingEditPaymentInput,
  type BillingOverview,
  type BillingPlanInput,
  type BillingPlanProvider,
  type BillingReadState,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect, Schema } from "effect";
import { isMissingFileError } from "../../backend/file-errors";
import {
  localDay,
  mergeColabDays,
  readChatgptSignIn,
  readChatgptSubscription,
  readClaudePlan,
  readColabLog,
  readGooglePlan,
  readMachineUse,
  readModalMonth,
} from "./billing-readers";
import type { BillingStore, ModalMonth, PlanReading, SavedPeriod } from "./billing-store";
import {
  type BillingStates,
  billingOverview,
  billingPlan,
  currentPeriod,
  type MachineUse,
  withPeriods,
} from "./billing-summary";

const logger = createMarionLogger("billing");

const CHATGPT_SUBSCRIPTION_URL = "https://chatgpt.com/backend-api/subscriptions";
const REQUEST_TIMEOUT_MS = 20_000;
const COMMAND_TIMEOUT_MS = 60_000;
const COMMAND_OUTPUT_LIMIT = 4 * 1024 * 1024;
const MODAL_HISTORY_MONTHS = 12;
const MODAL_READS_AT_ONCE = 2;
const COLAB_LOG_LIMIT = 64 * 1024 * 1024;
const COLAB_FRESH_MS = 5 * 60_000;
const REFRESH_FLOOR_MS = 60_000;
const FIRST_BACKGROUND_READ_MS = 3 * 60_000;
const BACKGROUND_READ_EVERY_MS = 6 * 60 * 60_000;

export class BillingFailure extends Schema.TaggedError<BillingFailure>()("BillingFailure", {
  cause: Schema.Defect(),
}) {}

export type MachineUseMode = "start" | "running";

export interface BillingServiceOptions {
  store: BillingStore;
  home: string;
  searchPath: () => Promise<readonly string[]>;
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  googlePlan: () => { planType: string | null } | null;
  machineUse: (sinceDay: string, untilDay: string, mode: MachineUseMode) => Promise<unknown>;
  now?: () => number;
}

interface PlanRead {
  state: BillingReadState;
  reading: PlanReading | null;
  earlier: SavedPeriod | null;
}

const NO_PLAN_READ: Pick<PlanRead, "reading" | "earlier"> = { reading: null, earlier: null };

export class BillingService {
  readonly #options: BillingServiceOptions;
  readonly #states: BillingStates = {
    plans: { claude: "unread", chatgpt: "unread", google: "unread" },
    modal: "unread",
    colab: "unread",
    value: "unread",
  };
  #use: MachineUse | null = null;
  #refreshing: Promise<void> | null = null;
  #refreshedAt = Number.NEGATIVE_INFINITY;
  #useReadAt = Number.NEGATIVE_INFINITY;

  constructor(options: BillingServiceOptions) {
    this.#options = options;
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  #today(): string {
    return localDay(this.#now());
  }

  startBackgroundReads(): () => void {
    const read = () => {
      Effect.runPromise(this.refresh("running")).catch((error: unknown) =>
        logger.warn("Could not read the billing data in the background.", toLogValue(error)),
      );
    };
    const first = setTimeout(read, FIRST_BACKGROUND_READ_MS);
    const every = setInterval(read, BACKGROUND_READ_EVERY_MS);
    first.unref();
    every.unref();
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }

  read(): BillingOverview {
    return billingOverview(this.#options.store.get(), this.#states, this.#use, this.#today());
  }

  readonly overview = Effect.fn("Billing.overview")(function* (this: BillingService, refresh: boolean) {
    if (refresh) yield* this.refresh("start");
    return this.read();
  });

  readonly refresh = Effect.fn("Billing.refresh")(function* (this: BillingService, mode: MachineUseMode) {
    if (this.#refreshing === null && this.#now() - this.#refreshedAt >= REFRESH_FLOOR_MS) {
      this.#refreshing = this.#refreshAll().finally(() => {
        this.#refreshing = null;
      });
    }
    const refreshing = this.#refreshing;
    yield* Effect.tryPromise({
      try: async () => {
        await refreshing;
        if (this.#now() - this.#useReadAt >= REFRESH_FLOOR_MS) await this.#refreshUse(mode);
      },
      catch: (cause) => new BillingFailure({ cause }),
    });
  });

  async #refreshAll(): Promise<void> {
    const [claude, chatgpt, google] = await Promise.all([
      this.#guard("claude", () => this.#readClaude()),
      this.#guard("chatgpt", () => this.#readChatgpt()),
      this.#guard("google", () => this.#readGoogle()),
      this.#refreshModal(),
      this.#refreshColab(),
    ]);
    await this.#save((file) => {
      const readings = { ...file.readings };
      if (claude.reading) readings.claude = claude.reading;
      if (chatgpt.reading) readings.chatgpt = chatgpt.reading;
      if (google.reading) readings.google = google.reading;
      return { ...file, readings };
    });
    const earlier = [claude, chatgpt, google].flatMap((read) => (read.earlier ? [read.earlier] : []));
    await this.#recordPeriods(earlier);
    this.#refreshedAt = this.#now();
  }

  async #recordPeriods(earlier: readonly SavedPeriod[]): Promise<void> {
    const today = this.#today();
    await this.#save((file) => {
      const known = earlier.filter(
        (period) =>
          !file.periods.some((entry) => entry.provider === period.provider && entry.start === period.start) &&
          file.readings[period.provider]?.periodStart !== period.start,
      );
      const current = (["claude", "chatgpt", "google"] as const).flatMap((provider) => {
        const period = currentPeriod(billingPlan(file, provider, "ready", today, null), today);
        return period ? [period] : [];
      });
      return withPeriods(file, [...known, ...current]);
    });
  }

  async #guard(provider: BillingPlanProvider, read: () => Promise<PlanRead>): Promise<PlanRead> {
    let result: PlanRead;
    try {
      result = await read();
    } catch (error) {
      logger.warn(`Could not read the ${provider} plan.`, toLogValue(error));
      result = { state: "failed", ...NO_PLAN_READ };
    }
    this.#states.plans[provider] = result.state;
    return result;
  }

  async #readClaude(): Promise<PlanRead> {
    const text = await readOptional(join(this.#options.home, ".claude.json"));
    if (text === null) return { state: "signed-out", ...NO_PLAN_READ };
    const reading = readJson(text, (value) => readClaudePlan(value, this.#readAt()));
    return reading ? { state: "ready", reading, earlier: null } : { state: "signed-out", ...NO_PLAN_READ };
  }

  async #readChatgpt(): Promise<PlanRead> {
    const text = await readOptional(join(this.#options.home, ".codex", "auth.json"));
    const signIn = text === null ? null : readJson(text, readChatgptSignIn);
    if (!signIn) return { state: "signed-out", ...NO_PLAN_READ };
    const earlier = signIn.earlier ? { provider: "chatgpt" as const, ...signIn.earlier } : null;
    const response = await this.#options.fetch(
      `${CHATGPT_SUBSCRIPTION_URL}?account_id=${encodeURIComponent(signIn.accountId)}`,
      {
        headers: {
          authorization: `Bearer ${signIn.accessToken}`,
          "chatgpt-account-id": signIn.accountId,
          accept: "application/json",
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        credentials: "omit",
        redirect: "error",
      },
    );
    if (response.status === 401 || response.status === 403) return { state: "signed-out", reading: null, earlier };
    if (!response.ok) throw new Error(`The ChatGPT plan request ended with HTTP ${response.status}.`);
    const reading = readChatgptSubscription(await response.json(), this.#readAt());
    if (!reading) throw new Error("The ChatGPT plan answer has no plan.");
    return { state: "ready", reading, earlier };
  }

  async #readGoogle(): Promise<PlanRead> {
    const account = this.#options.googlePlan();
    if (!account) return { state: "signed-out", ...NO_PLAN_READ };
    return { state: "ready", reading: readGooglePlan(account.planType, this.#readAt()), earlier: null };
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

  async #refreshUse(mode: MachineUseMode): Promise<void> {
    const today = this.#today();
    const file = this.#options.store.get();
    const starts = (["claude", "chatgpt", "google"] as const).flatMap((provider) => {
      const start = billingPlan(file, provider, "ready", today, null).periodStart;
      return start !== null && start <= today ? [start] : [];
    });
    const since = [`${today.slice(0, 7)}-01`, ...starts].sort()[0] ?? today;
    try {
      const use = readMachineUse(await this.#options.machineUse(since, today, mode));
      if (!use) throw new Error("The usage answer has no days.");
      this.#use = use;
      this.#useReadAt = this.#now();
      this.#states.value = use.accessMissing && use.readProviders.length === 0 ? "not-allowed" : "ready";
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
    return new Promise((resolve, reject) => {
      execFile(
        command,
        [...args],
        {
          cwd: this.#options.home,
          env: { HOME: this.#options.home, PATH: path, LANG: "en_US.UTF-8", NO_COLOR: "1", TERM: "dumb" },
          timeout: COMMAND_TIMEOUT_MS,
          killSignal: "SIGKILL",
          maxBuffer: COMMAND_OUTPUT_LIMIT,
          encoding: "utf8",
        },
        (error, stdout) => {
          if (error)
            reject(new Error(`A billing command ended with ${error.killed ? "a timeout" : String(error.code)}.`));
          else resolve(stdout);
        },
      ).stdin?.end();
    });
  }

  #readAt(): string {
    return new Date(this.#now()).toISOString();
  }

  #save(change: Parameters<BillingStore["update"]>[0]): Promise<void> {
    return Effect.runPromise(this.#options.store.update(change));
  }

  readonly savePlan = Effect.fn("Billing.savePlan")(function* (this: BillingService, input: BillingPlanInput) {
    const { provider, ...choice } = input;
    yield* this.#options.store.update((file) => {
      const { [provider]: _previous, ...others } = file.choices;
      const empty = choice.name === null && choice.priceUsd === null && choice.nextDate === null;
      return { ...file, choices: empty ? others : { ...others, [provider]: choice } };
    });
    yield* Effect.tryPromise({ try: () => this.#recordPeriods([]), catch: (cause) => new BillingFailure({ cause }) });
    return this.read();
  });

  readonly addPayments = Effect.fn("Billing.addPayments")(function* (
    this: BillingService,
    input: BillingAddPaymentsInput,
  ) {
    yield* this.#options.store.update((file) => {
      const payments = [...file.payments];
      const left = [...file.payments];
      for (const payment of input.payments) {
        const same = left.findIndex(
          (entry) =>
            entry.service === input.service && entry.date === payment.date && entry.amountUsd === payment.amountUsd,
        );
        if (same !== -1) {
          left.splice(same, 1);
          continue;
        }
        if (payments.length >= BILLING_LIMITS.payments) throw new Error(sourceText("error.billing.tooManyPayments"));
        payments.push({ id: randomUUID(), service: input.service, ...payment });
      }
      return payments.length === file.payments.length ? file : { ...file, payments };
    });
    return this.read();
  });

  readonly editPayment = Effect.fn("Billing.editPayment")(function* (
    this: BillingService,
    input: BillingEditPaymentInput,
  ) {
    yield* this.#options.store.update((file) => {
      if (!file.payments.some((payment) => payment.id === input.id))
        throw new Error(sourceText("error.billing.paymentGone"));
      return { ...file, payments: file.payments.map((payment) => (payment.id === input.id ? input : payment)) };
    });
    return this.read();
  });

  readonly removePayment = Effect.fn("Billing.removePayment")(function* (this: BillingService, id: string) {
    yield* this.#options.store.update((file) =>
      file.payments.some((payment) => payment.id === id)
        ? { ...file, payments: file.payments.filter((payment) => payment.id !== id) }
        : file,
    );
    return this.read();
  });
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
