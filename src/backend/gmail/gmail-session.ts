import type { Duplex } from "node:stream";
import { connect as connectTls } from "node:tls";
import { sourceText } from "@marion/i18n/source";
import { Effect } from "effect";
import { ImapConnection, type ImapResponse, type ImapResult, imapQuote } from "../messaging-gateways/imap-client";
import { dmarcPassed, resultsAboveSender } from "../messaging-gateways/mail-auth";
import { GmailFailure } from "./gmail-failure";
import type { GmailMail } from "./gmail-mail";
import { readMail } from "./gmail-mime";

const GMAIL_HOST = "imap.gmail.com";
const GMAIL_PORT = 993;
const GMAIL_AUTH_SERVER = "mx.google.com";
const CONNECT_TIMEOUT_MS = 20_000;
const SILENT_TIMEOUT_MS = 40_000;
const COMMAND_TIMEOUT_MS = 240_000;
const DATED_MAILS = 5_000;
const DATES_AT_ONCE = 500;
export const GMAIL_FETCH_BATCH = 10;
const FIRST_BYTES = 256 * 1024;
const LARGE_BYTES = 3 * 1024 * 1024;
const PREVIEW_BYTES = 48 * 1024;
const BUSY_REPLY = /\[(?:UNAVAILABLE|INUSE|LIMIT|OVERQUOTA|SERVERBUG)\]|too many|try again/iu;
const ALL_MAIL_FLAG = /(?:^|\s)\\All(?:\s|$)/iu;
const LIST_REPLY = /^\* (?:LIST|XLIST) \(([^)]*)\) (?:"(?:[^"\\]|\\.)"|NIL) (.*)$/iu;
const LITERAL_MARK = String.fromCharCode(0);
const QUOTED_BODY = /BODY\[\](?:<\d+>)? "((?:[^"\\]|\\.)*)"/iu;
const CONTROL_CHARACTERS = /\p{Cc}+/gu;
const ASCII_ONLY = /^[ -~]*$/u;
const INTERNAL_DATE = /INTERNALDATE "\s?(\d{1,2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2})"/u;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

export type GmailConnect = () => Duplex;

export interface GmailSignIn {
  address: string;
  appPassword: string;
}

export interface GmailTimeouts {
  connectMs?: number;
  silentMs?: number;
  commandMs?: number;
}

export type GmailDetail = "full" | "preview" | "whole";
export type SessionMail = Omit<GmailMail, "accountId" | "account">;

export interface ReadMail {
  mail: SessionMail;
  complete: boolean;
}

export interface GmailRead {
  mails: ReadMail[];
  unreadable: number[];
}

export const connectToGmail: GmailConnect = () =>
  connectTls({ host: GMAIL_HOST, port: GMAIL_PORT, servername: GMAIL_HOST, rejectUnauthorized: true });

function gmailUnreachable(): GmailFailure {
  return new GmailFailure({ reason: "unreachable", message: sourceText("error.connector.gmailUnreachable") });
}

function gmailRefused(): GmailFailure {
  return new GmailFailure({ reason: "refused", message: sourceText("error.connector.gmailRefused") });
}

function mailboxName(token: string, literals: readonly Buffer[]): string {
  if (token.startsWith(LITERAL_MARK)) return literals[Number(token.slice(1))]?.toString("utf8") ?? "";
  if (token.startsWith('"')) return token.slice(1, -1).replace(/\\(.)/gu, "$1");
  return token;
}

function allMailFolder(responses: readonly ImapResponse[]): string | null {
  for (const response of responses) {
    const match = LIST_REPLY.exec(response.text);
    if (match && ALL_MAIL_FLAG.test(match[1] ?? "")) return mailboxName((match[2] ?? "").trim(), response.literals);
  }
  return null;
}

function foundUids(responses: readonly ImapResponse[]): number[] {
  const found = responses
    .flatMap((response) => (/^\* SEARCH\b/iu.test(response.text) ? response.text.slice(8).trim().split(" ") : []))
    .map(Number)
    .filter((uid) => Number.isSafeInteger(uid) && uid > 0);
  return [...new Set(found)].sort((left, right) => right - left);
}

function internalDate(text: string): Date | null {
  const match = INTERNAL_DATE.exec(text);
  if (!match) return null;
  const [, day, monthName = "", year, hour, minute, second, sign, zoneHours, zoneMinutes] = match;
  const month = MONTHS.indexOf(monthName.toLowerCase());
  if (month < 0) return null;
  const offset = (Number(zoneHours) * 60 + Number(zoneMinutes)) * (sign === "-" ? -1 : 1);
  return new Date(Date.UTC(Number(year), month, Number(day), Number(hour), Number(minute) - offset, Number(second)));
}

function receivedAt(responseText: string, dateHeader: string): string {
  const received = internalDate(responseText) ?? new Date(dateHeader);
  return Number.isNaN(received.getTime()) ? new Date(0).toISOString() : received.toISOString();
}

function responseUid(response: ImapResponse): number | null {
  const uid = /[ (]UID (\d+)/u.exec(response.text.replace(QUOTED_BODY, ""))?.[1];
  return uid === undefined ? null : Number(uid);
}

function bodyBytes(response: ImapResponse): Buffer | null {
  if (!response.text.includes("BODY[]")) return null;
  const quoted = QUOTED_BODY.exec(response.text)?.[1];
  return quoted === undefined ? (response.literals[0] ?? null) : Buffer.from(quoted.replace(/\\(.)/gu, "$1"), "utf8");
}

function fetchedMail(response: ImapResponse, bytes: number): ReadMail | null {
  const uid = responseUid(response);
  const raw = bodyBytes(response);
  if (uid === null || raw === null) return null;
  const content = readMail(raw, { truncated: raw.length >= bytes });
  return {
    complete: content.complete,
    mail: {
      uid,
      messageId: content.messageId,
      from: content.from,
      subject: content.subject,
      receivedAt: receivedAt(response.text, content.date),
      verified:
        content.oneSender &&
        resultsAboveSender(content.headerText) &&
        dmarcPassed(content.headerText, content.from.address, GMAIL_AUTH_SERVER),
      text: content.text,
      ...(content.cut || !content.complete ? { truncated: true } : {}),
    },
  };
}

export function gmailQuery(typed: string): string {
  return typed.replace(CONTROL_CHARACTERS, " ").trim();
}

export function newestFirst(mails: readonly SessionMail[]): SessionMail[] {
  return mails.toSorted((left, right) => right.receivedAt.localeCompare(left.receivedAt) || right.uid - left.uid);
}

export class GmailSession {
  readonly #connection: ImapConnection;
  readonly #stream: Duplex;
  readonly #timeouts: GmailTimeouts;
  #inboxOnly = false;
  #heard: () => void = () => undefined;

  private constructor(stream: Duplex, timeouts: GmailTimeouts) {
    this.#stream = stream;
    this.#connection = new ImapConnection(stream);
    this.#timeouts = timeouts;
    stream.on("data", () => this.#heard());
  }

  static readonly open = Effect.fn("GmailSession.open")(function* (
    connect: GmailConnect,
    signIn: GmailSignIn,
    timeouts: GmailTimeouts = {},
    opened: (session: GmailSession) => void = () => undefined,
  ) {
    const stream = yield* Effect.try({ try: connect, catch: gmailUnreachable });
    const session = new GmailSession(stream, timeouts);
    opened(session);
    yield* session
      .#start(signIn, timeouts.connectMs ?? CONNECT_TIMEOUT_MS)
      .pipe(Effect.onError(() => Effect.sync(() => session.close())));
    return session;
  });

  get inboxOnly(): boolean {
    return this.#inboxOnly;
  }

  get usable(): boolean {
    return !this.#stream.destroyed && this.#stream.readable;
  }

  close(): void {
    try {
      this.#connection.logout();
    } finally {
      this.#connection.close();
    }
  }

  #ask<A>(
    ask: (signal: AbortSignal) => Promise<A>,
    silentMs: number = this.#timeouts.silentMs ?? SILENT_TIMEOUT_MS,
  ): Effect.Effect<A, GmailFailure> {
    return Effect.tryPromise({
      try: async (signal) => {
        const stop = new AbortController();
        const silent = setTimeout(() => stop.abort(), silentMs);
        const slow = setTimeout(() => stop.abort(), this.#timeouts.commandMs ?? COMMAND_TIMEOUT_MS);
        this.#heard = () => silent.refresh();
        try {
          return await ask(AbortSignal.any([signal, stop.signal]));
        } finally {
          this.#heard = () => undefined;
          clearTimeout(silent);
          clearTimeout(slow);
        }
      },
      catch: gmailUnreachable,
    });
  }

  #command(command: string, silentMs?: number): Effect.Effect<ImapResult, GmailFailure> {
    return this.#ask((signal) => this.#connection.command(command, signal), silentMs);
  }

  readonly #accepted = Effect.fn("GmailSession.accepted")(function* (this: GmailSession, command: string) {
    const result = yield* this.#command(command);
    if (result.status !== "OK") return yield* gmailUnreachable();
    return result.untagged;
  });

  readonly #start = Effect.fn("GmailSession.start")(function* (
    this: GmailSession,
    signIn: GmailSignIn,
    connectMs: number,
  ) {
    const greeting = yield* this.#ask((signal) => this.#connection.next(signal), connectMs);
    if (!greeting.text.startsWith("* OK")) return yield* gmailUnreachable();
    const line = yield* Effect.try({
      try: () => `LOGIN ${imapQuote(signIn.address)} ${imapQuote(signIn.appPassword)}`,
      catch: gmailRefused,
    });
    const login = yield* this.#command(line, connectMs);
    if (login.status === "NO" && !BUSY_REPLY.test(login.text)) return yield* gmailRefused();
    if (login.status !== "OK") return yield* gmailUnreachable();
    const folder = allMailFolder(yield* this.#accepted('LIST "" "*"'));
    this.#inboxOnly = folder === null;
    const examine = yield* Effect.try({
      try: () => `EXAMINE ${imapQuote(folder ?? "INBOX")}`,
      catch: gmailUnreachable,
    });
    yield* this.#accepted(examine);
  });

  readonly find = Effect.fn("GmailSession.find")(function* (this: GmailSession, query: string, limit: number) {
    const uids = foundUids(yield* ASCII_ONLY.test(query) ? this.#searchAscii(query) : this.#searchUtf8(query));
    return uids.length > limit ? yield* this.#newestDated(uids.slice(0, DATED_MAILS)) : uids;
  });

  readonly #newestDated = Effect.fn("GmailSession.newestDated")(function* (
    this: GmailSession,
    uids: readonly number[],
  ) {
    const dates = new Map<number, number>();
    for (let start = 0; start < uids.length; start += DATES_AT_ONCE) {
      const some = uids.slice(start, start + DATES_AT_ONCE);
      for (const response of yield* this.#accepted(`UID FETCH ${some.join(",")} (UID INTERNALDATE)`)) {
        const uid = responseUid(response);
        const date = internalDate(response.text);
        if (uid !== null && date !== null) dates.set(uid, date.getTime());
      }
    }
    return uids.toSorted((left, right) => (dates.get(right) ?? 0) - (dates.get(left) ?? 0) || right - left);
  });

  #searchAscii(query: string): Effect.Effect<ImapResponse[], GmailFailure> {
    return Effect.suspend(() => this.#accepted(`UID SEARCH X-GM-RAW ${imapQuote(query)}`));
  }

  readonly #searchUtf8 = Effect.fn("GmailSession.searchUtf8")(function* (this: GmailSession, query: string) {
    const result = yield* this.#ask(async (signal) => {
      const size = Buffer.byteLength(query, "utf8");
      const tag = await this.#connection.start(`UID SEARCH CHARSET UTF-8 X-GM-RAW {${size}}`, signal);
      this.#connection.write(query);
      return this.#connection.finish(tag, signal);
    });
    if (result.status !== "OK") return yield* gmailUnreachable();
    return result.untagged;
  });

  readonly read = Effect.fn("GmailSession.read")(function* (
    this: GmailSession,
    uids: readonly number[],
    detail: GmailDetail,
  ) {
    const bytes = detail === "preview" ? PREVIEW_BYTES : detail === "whole" ? LARGE_BYTES : FIRST_BYTES;
    const batch = yield* this.#fetch(uids, bytes);
    const mails = new Map(batch.mails.map((read) => [read.mail.uid, read]));
    const unreadable: number[] = [];
    for (const uid of uids.filter((wanted) => !mails.has(wanted))) {
      const { accepted, answered, mails: found } = yield* this.#fetch([uid], bytes);
      const [read] = found;
      if (read) mails.set(uid, read);
      else if (!accepted || answered) unreadable.push(uid);
    }
    return { mails: [...mails.values()], unreadable } satisfies GmailRead;
  });

  readonly #fetch = Effect.fn("GmailSession.fetch")(function* (
    this: GmailSession,
    uids: readonly number[],
    bytes: number,
  ) {
    const result = yield* this.#command(`UID FETCH ${uids.join(",")} (UID INTERNALDATE BODY.PEEK[]<0.${bytes}>)`);
    if (result.status === "BAD" || (result.status === "NO" && BUSY_REPLY.test(result.text)))
      return yield* gmailUnreachable();
    const answers = result.untagged.filter((response) => uids.includes(responseUid(response) ?? 0));
    return {
      accepted: result.status === "OK",
      answered: answers.length > 0,
      mails: answers.flatMap((response) => fetchedMail(response, bytes) ?? []),
    };
  });
}
