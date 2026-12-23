import { randomUUID } from "node:crypto";
import {
  GMAIL_LIMITS,
  type GmailAccount,
  type GmailAccountState,
  type GmailAgentsInput,
  type GmailConnectInput,
  type GmailConnectorStatus,
  gmailAddress,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, registerSecretValue } from "@marion/logging";
import { Effect, Exit, Result, Semaphore } from "effect";
import type { GatewayCredentialPort } from "../messaging-gateways/messaging-gateways";
import { GmailFailure } from "./gmail-failure";
import type { GmailMail, GmailMailSource, GmailSearch } from "./gmail-mail";
import {
  connectToGmail,
  GMAIL_FETCH_BATCH,
  type GmailConnect,
  GmailSession,
  type GmailSignIn,
  type GmailTimeouts,
  gmailQuery,
  newestFirst,
  type SessionMail,
} from "./gmail-session";

const logger = createMarionLogger("gmail");
const SEARCH_LIMIT = 1_000;
const IDLE_MS = 30_000;
const QUICK_MS = 60_000;
const STEP_MS = 300_000;
const SAME_STATE_MS = 60_000;
const APP_PASSWORD = /^[a-z0-9]{16}$/iu;
const PASTED_SPACES = /[\s\u200b-\u200f\u2060\ufeff]+/gu;
const PASSWORD_FIELD = "appPassword";

interface GmailRecordStore {
  get: () => GmailConnectorStatus;
  update: (
    change: (current: GmailConnectorStatus) => GmailConnectorStatus,
  ) => Effect.Effect<GmailConnectorStatus, { readonly cause: unknown }>;
}

export interface GmailServiceOptions {
  store: GmailRecordStore;
  credentials: GatewayCredentialPort;
  agentExists: (agentId: string) => boolean;
  connect?: GmailConnect;
  timeouts?: GmailTimeouts & { quickMs?: number; stepMs?: number };
  idleMs?: number;
}

interface ParkedSession {
  session: GmailSession;
  timer: NodeJS.Timeout;
  parkedAt: number;
}

interface SessionUse {
  newSignIn?: boolean;
  sameStateMs?: number;
}

function withinTime(milliseconds: number) {
  return <A>(operation: Effect.Effect<A, GmailFailure>): Effect.Effect<A, GmailFailure> =>
    operation.pipe(
      Effect.timeoutOrElse({
        duration: milliseconds,
        orElse: () =>
          Effect.fail(new GmailFailure({ reason: "slow", message: sourceText("error.connector.gmailSlow") })),
      }),
    );
}

function invalid(message: string): GmailFailure {
  return new GmailFailure({ reason: "invalid", message });
}

function gone(): GmailFailure {
  return new GmailFailure({ reason: "gone", message: sourceText("error.connector.gmailAccountGone") });
}

function passwordUnreadable(): GmailFailure {
  return new GmailFailure({ reason: "no-password", message: sourceText("error.connector.gmailPasswordUnreadable") });
}

function withFolder(account: GmailAccount, inboxOnly: boolean | undefined): GmailAccount {
  const { inboxOnly: _known, ...rest } = account;
  return inboxOnly ? { ...rest, inboxOnly } : rest;
}

function saveFailed(): GmailFailure {
  return invalid(sourceText("error.connector.gmailSaveFailed"));
}

export function gmailAppPassword(pasted: string): string {
  const password = pasted.replace(PASTED_SPACES, "");
  registerSecretValue(pasted.trim());
  registerSecretValue(password);
  return password;
}

export class GmailService implements GmailMailSource {
  readonly #options: GmailServiceOptions;
  readonly #listeners = new Set<(status: GmailConnectorStatus) => void>();
  readonly #locks = new Map<string, Semaphore.Semaphore>();
  readonly #parked = new Map<string, ParkedSession>();
  readonly #sessions = new Set<GmailSession>();
  readonly #running = new Map<string, GmailSession>();
  readonly #leaving = new Set<string>();
  readonly #deletedAgents = new Set<string>();
  readonly #changes = Semaphore.makeUnsafe(1);
  #disposed = false;

  constructor(options: GmailServiceOptions) {
    this.#options = options;
  }

  status(): GmailConnectorStatus {
    const { accounts, agentIds } = this.#options.store.get();
    return { accounts: accounts.map((account) => ({ ...account })), agentIds: [...agentIds] };
  }

  accountIds(): readonly string[] {
    return this.#options.store.get().accounts.map((account) => account.id);
  }

  allows(agentId: string): boolean {
    return !this.#deletedAgents.has(agentId) && this.#options.store.get().agentIds.includes(agentId);
  }

  onChanged(listener: (status: GmailConnectorStatus) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  readonly connect = Effect.fn("GmailService.connect")(function* (this: GmailService, input: GmailConnectInput) {
    const address = gmailAddress(input.address);
    const appPassword = gmailAppPassword(input.appPassword);
    if (address === null) return yield* invalid(sourceText("error.connector.gmailAddressInvalid"));
    if (!APP_PASSWORD.test(appPassword)) return yield* invalid(sourceText("error.connector.gmailPasswordInvalid"));
    yield* this.#roomFor(address);
    const session = yield* this.#openSession({ address, appPassword }).pipe(withinTime(this.#quickMs()));
    const { inboxOnly } = session;
    this.#end(session);
    yield* this.#changes.withPermit(
      Effect.uninterruptible(
        Effect.gen({ self: this }, function* () {
          const known = yield* this.#roomFor(address);
          const id = known ?? randomUUID();
          yield* Effect.tryPromise({
            try: () => this.#options.credentials.set(id, { [PASSWORD_FIELD]: appPassword }),
            catch: saveFailed,
          });
          this.#drop(id);
          const checkedAt = new Date().toISOString();
          const account = withFolder({ id, address, state: "connected", checkedAt }, inboxOnly);
          yield* this.#save((current) => ({
            ...current,
            accounts: current.accounts.some((known) => known.id === id)
              ? current.accounts.map((known) => (known.id === id ? account : known))
              : [...current.accounts, account],
          })).pipe(Effect.tapError(() => (known === null ? this.#forgetPassword(id) : Effect.void)));
        }),
      ),
    );
    return this.status();
  });

  #forgetPassword(accountId: string): Effect.Effect<void> {
    return Effect.promise(() => this.#options.credentials.clear(accountId).catch(() => undefined));
  }

  readonly disconnect = Effect.fn("GmailService.disconnect")(function* (this: GmailService, accountId: string) {
    yield* this.#changes.withPermit(
      Effect.uninterruptible(
        Effect.gen({ self: this }, function* () {
          this.#leaving.add(accountId);
          this.#drop(accountId);
          const running = this.#running.get(accountId);
          if (running) this.#end(running);
          yield* Effect.tryPromise({ try: () => this.#options.credentials.clear(accountId), catch: saveFailed });
          yield* this.#save((current) => ({
            ...current,
            accounts: current.accounts.filter((account) => account.id !== accountId),
          }));
        }).pipe(Effect.ensuring(Effect.sync(() => this.#leaving.delete(accountId)))),
      ),
    );
    this.#locks.delete(accountId);
    return this.status();
  });

  readonly check = Effect.fn("GmailService.check")(function* (this: GmailService, accountId: string) {
    const account = yield* this.#account(accountId);
    const checked = yield* Effect.result(
      this.#withSession(account, () => Effect.void, { newSignIn: true, sameStateMs: 0 }).pipe(
        withinTime(this.#quickMs()),
      ),
    );
    if (Result.isFailure(checked) && checked.failure.reason === "slow") return yield* checked.failure;
    return this.status();
  });

  readonly setAgents = Effect.fn("GmailService.setAgents")(function* (this: GmailService, input: GmailAgentsInput) {
    const chosen = [...new Set(input.agentIds)];
    yield* this.#save((current) => ({
      ...current,
      agentIds: chosen.filter((agentId) => this.#options.agentExists(agentId)).slice(0, GMAIL_LIMITS.agents),
    }));
    for (const agentId of this.#options.store.get().agentIds) this.#deletedAgents.delete(agentId);
    return this.status();
  });

  readonly allowAgent = Effect.fn("GmailService.allowAgent")(function* (this: GmailService, agentId: string) {
    return yield* this.setAgents({ agentIds: [...this.#options.store.get().agentIds, agentId] });
  });

  readonly agentDeleted = Effect.fn("GmailService.agentDeleted")(function* (this: GmailService, agentId: string) {
    this.#deletedAgents.add(agentId);
    yield* this.#keepAgents((id) => id !== agentId);
    this.#deletedAgents.delete(agentId);
  });

  readonly forgetMissingAgents = Effect.fn("GmailService.forgetMissingAgents")(function* (this: GmailService) {
    yield* this.#keepAgents((id) => this.#options.agentExists(id));
  });

  #keepAgents(keeps: (agentId: string) => boolean): Effect.Effect<void, GmailFailure> {
    return this.#save((current) =>
      current.agentIds.every(keeps) ? current : { ...current, agentIds: current.agentIds.filter(keeps) },
    );
  }

  readonly search = (input: GmailSearch): Effect.Effect<GmailMail[], GmailFailure> => this.#search(input, "full");

  readonly preview = (input: GmailSearch): Effect.Effect<GmailMail[], GmailFailure> =>
    this.#search(input, "preview").pipe(withinTime(this.#quickMs()));

  readonly read = Effect.fn("GmailService.read")(function* (this: GmailService, accountId: string, uid: number) {
    const account = yield* this.#account(accountId);
    const { mails, unreadable } = yield* this.#readMails(account, [uid], "full").pipe(withinTime(this.#quickMs()));
    if (unreadable > 0) return yield* invalid(sourceText("error.connector.gmailMailUnreadable"));
    return this.#owned(account, mails)[0] ?? null;
  });

  dispose(): void {
    this.#disposed = true;
    for (const parked of this.#parked.values()) clearTimeout(parked.timer);
    this.#parked.clear();
    for (const session of this.#sessions) session.close();
    this.#sessions.clear();
    this.#running.clear();
    this.#listeners.clear();
  }

  readonly #search = Effect.fn("GmailService.search")(function* (
    this: GmailService,
    input: GmailSearch,
    detail: "full" | "preview",
  ) {
    const account = yield* this.#account(input.accountId);
    const limit = Math.min(SEARCH_LIMIT, Math.floor(input.limit));
    const query = gmailQuery(input.query);
    if (query === "" || !(limit >= 1)) return yield* invalid(sourceText("error.connector.gmailQueryInvalid"));
    const uids = yield* this.#withSession(account, (session) => session.find(query, limit));
    const found: SessionMail[] = [];
    let start = 0;
    let unread = 0;
    while (start < uids.length && found.length < limit) {
      const batch = uids.slice(start, start + Math.min(GMAIL_FETCH_BATCH, limit - found.length));
      const { mails, unreadable } = yield* this.#readMails(account, batch, detail);
      found.push(...mails);
      unread += unreadable;
      start += batch.length;
    }
    if (unread > 0) {
      logger.warn("Gmail did not give some mails of a search.", { mails: unread });
      input.onMissed?.(unread);
    }
    return this.#owned(account, newestFirst(found));
  });

  readonly #readMails = Effect.fn("GmailService.readMails")(function* (
    this: GmailService,
    account: GmailAccount,
    uids: readonly number[],
    detail: "full" | "preview",
  ) {
    yield* Effect.yieldNow;
    const batch = yield* this.#withSession(account, (session) => session.read(uids, detail));
    const mails: SessionMail[] = [];
    for (const { mail, complete } of batch.mails) {
      if (complete || detail === "preview") {
        mails.push(mail);
        continue;
      }
      yield* Effect.yieldNow;
      const whole = yield* this.#withSession(account, (session) => session.read([mail.uid], "whole"));
      mails.push(whole.mails[0]?.mail ?? mail);
    }
    return { mails, unreadable: batch.unreadable.length };
  });

  #owned(account: GmailAccount, mails: readonly SessionMail[]): GmailMail[] {
    return mails.map((mail) => ({ accountId: account.id, account: account.address, ...mail }));
  }

  readonly #account = Effect.fn("GmailService.account")(function* (this: GmailService, accountId: string) {
    const account = this.#known(accountId);
    if (!account || this.#disposed) return yield* gone();
    return account;
  });

  #known(accountId: string): GmailAccount | undefined {
    if (this.#leaving.has(accountId)) return undefined;
    return this.#options.store.get().accounts.find((account) => account.id === accountId);
  }

  readonly #roomFor = Effect.fn("GmailService.roomFor")(function* (this: GmailService, address: string) {
    const { accounts } = this.#options.store.get();
    const known = accounts.find((account) => account.address === address);
    if (!known && accounts.length >= GMAIL_LIMITS.accounts)
      return yield* invalid(sourceText("error.connector.gmailAccountLimit", { limit: String(GMAIL_LIMITS.accounts) }));
    return known?.id ?? null;
  });

  readonly #save = Effect.fn("GmailService.save")(function* (
    this: GmailService,
    change: (current: GmailConnectorStatus) => GmailConnectorStatus,
  ) {
    let changed = false;
    yield* this.#options.store
      .update((current) => {
        const next = change(current);
        changed = next !== current;
        return next;
      })
      .pipe(Effect.mapError(saveFailed));
    if (!changed) return;
    const status = this.status();
    for (const listener of this.#listeners) listener(status);
  });

  #openSession(
    signIn: GmailSignIn,
    opened: (session: GmailSession) => void = () => undefined,
  ): Effect.Effect<GmailSession, GmailFailure> {
    return Effect.suspend(() => {
      if (this.#disposed) return Effect.fail(gone());
      let session: GmailSession | null = null;
      return GmailSession.open(this.#options.connect ?? connectToGmail, signIn, this.#options.timeouts, (next) => {
        session = next;
        this.#sessions.add(next);
        opened(next);
      }).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            if (session) this.#sessions.delete(session);
          }),
        ),
      );
    });
  }

  #lock(accountId: string): Semaphore.Semaphore {
    const known = this.#locks.get(accountId);
    if (known) return known;
    const lock = Semaphore.makeUnsafe(1);
    this.#locks.set(accountId, lock);
    return lock;
  }

  #take(accountId: string): GmailSession | null {
    const parked = this.#parked.get(accountId);
    if (!parked) return null;
    clearTimeout(parked.timer);
    this.#parked.delete(accountId);
    if (parked.session.usable && Date.now() - parked.parkedAt < this.#idleMs()) return parked.session;
    this.#end(parked.session);
    return null;
  }

  #idleMs(): number {
    return this.#options.idleMs ?? IDLE_MS;
  }

  #quickMs(): number {
    return this.#options.timeouts?.quickMs ?? QUICK_MS;
  }

  #end(session: GmailSession): void {
    session.close();
    this.#sessions.delete(session);
  }

  #drop(accountId: string): void {
    const session = this.#take(accountId);
    if (session) this.#end(session);
  }

  #park(account: GmailAccount, session: GmailSession, appPassword: string): void {
    if (this.#disposed || this.#password(account.id) !== appPassword) {
      this.#end(session);
      return;
    }
    const timer = setTimeout(() => this.#drop(account.id), this.#idleMs());
    timer.unref();
    this.#parked.set(account.id, { session, timer, parkedAt: Date.now() });
  }

  #withSession<A>(
    account: GmailAccount,
    use: (session: GmailSession) => Effect.Effect<A, GmailFailure>,
    options: SessionUse = {},
  ): Effect.Effect<A, GmailFailure> {
    return this.#lock(account.id)
      .withPermit(this.#attempt(account, use, options, true))
      .pipe(withinTime(this.#options.timeouts?.stepMs ?? STEP_MS));
  }

  #attempt<A>(
    account: GmailAccount,
    use: (session: GmailSession) => Effect.Effect<A, GmailFailure>,
    options: SessionUse,
    mayRepeat: boolean,
  ): Effect.Effect<A, GmailFailure> {
    return Effect.gen({ self: this }, function* () {
      yield* this.#account(account.id);
      const appPassword = this.#password(account.id);
      if (options.newSignIn) this.#drop(account.id);
      const parked = this.#take(account.id);
      let wasDropped = false;
      let current = parked;
      const start = (session: GmailSession) => {
        current = session;
        this.#running.set(account.id, session);
      };
      const used = yield* Effect.gen({ self: this }, function* () {
        if (!appPassword) return yield* passwordUnreadable();
        if (parked) start(parked);
        const session = parked ?? (yield* this.#openSession({ address: account.address, appPassword }, start));
        return { result: yield* use(session), inboxOnly: session.inboxOnly };
      }).pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            this.#running.delete(account.id);
            if (current === null) return;
            wasDropped = parked !== null && !parked.usable;
            if (Exit.isSuccess(exit) && appPassword) this.#park(account, current, appPassword);
            else this.#end(current);
          }),
        ),
        Effect.result,
      );
      const { sameStateMs } = options;
      if (Result.isSuccess(used)) {
        const { result, inboxOnly } = used.success;
        yield* this.#noteState(account.id, "connected", { inboxOnly, sameStateMs });
        return result;
      }
      const isOldPassword = this.#password(account.id) !== appPassword;
      if (mayRepeat && (wasDropped || isOldPassword)) return yield* this.#attempt(account, use, options, false);
      if (!this.#known(account.id)) return yield* gone();
      if (!isOldPassword) yield* this.#noteFailure(account.id, used.failure, sameStateMs);
      return yield* used.failure;
    });
  }

  #password(accountId: string): string | undefined {
    return this.#options.credentials.get(accountId)?.[PASSWORD_FIELD];
  }

  #noteFailure(accountId: string, failure: GmailFailure, sameStateMs?: number): Effect.Effect<void> {
    return failure.reason === "refused" || failure.reason === "unreachable" || failure.reason === "no-password"
      ? this.#noteState(accountId, failure.reason, { sameStateMs })
      : Effect.void;
  }

  readonly #noteState = Effect.fn("GmailService.noteState")(function* (
    this: GmailService,
    accountId: string,
    state: GmailAccountState,
    { sameStateMs = SAME_STATE_MS, inboxOnly }: { sameStateMs?: number | undefined; inboxOnly?: boolean } = {},
  ) {
    const known = this.#known(accountId);
    if (this.#disposed || !known) return;
    const now = Date.now();
    const onlyInbox = inboxOnly ?? known.inboxOnly === true;
    const same = known.state === state && (known.inboxOnly === true) === onlyInbox;
    if (same && known.checkedAt !== null && now - Date.parse(known.checkedAt) < sameStateMs) return;
    const checkedAt = new Date(now).toISOString();
    yield* Effect.result(
      this.#save((current) => ({
        ...current,
        accounts: current.accounts.map((account) =>
          account.id === accountId ? withFolder({ ...account, state, checkedAt }, onlyInbox) : account,
        ),
      })),
    );
  });
}
