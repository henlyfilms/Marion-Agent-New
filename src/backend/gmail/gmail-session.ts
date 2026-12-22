import type { Duplex } from "node:stream";
import { connect as connectTls } from "node:tls";
import { sourceText } from "@marion/i18n/source";
import { Effect } from "effect";
import { ImapConnection, type ImapResponse, type ImapResult, imapQuote } from "../messaging-gateways/imap-client";
import { mailSenderVerified, resultsAboveSender } from "../messaging-gateways/mail-auth";
import { GmailFailure } from "./gmail-failure";
import type { GmailMail } from "./gmail-mail";
import { readMail } from "./gmail-mime";

const GMAIL_HOST = "imap.gmail.com";
const GMAIL_PORT = 993;
const GMAIL_AUTH_SERVER = "mx.google.com";
const CONNECT_TIMEOUT_MS = 20_000;
const COMMAND_TIMEOUT_MS = 60_000;
export const GMAIL_FETCH_BATCH = 10;
const FIRST_BYTES = 256 * 1024;
const LARGE_BYTES = 3 * 1024 * 1024;
const PREVIEW_BYTES = 48 * 1024;
const BUSY_REPLY = /\[(?:UNAVAILABLE|INUSE|LIMIT|OVERQUOTA|SERVERBUG)\]|too many|try again/iu;
const ALL_MAIL_FLAG = /(?:^|\s)\\All(?:\s|$)/iu;
const LIST_REPLY = /^\* (?:LIST|XLIST) \(([^)]*)\) (?:"(?:[^"\\]|\\.)"|NIL) (.*)$/iu;
const LITERAL_MARK = String.fromCharCode(0);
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
  commandMs?: number;
}

export type GmailDetail = "full" | "preview";
export type SessionMail = Omit<GmailMail, "accountId" | "account">;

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
  return responses
    .flatMap((response) => (response.text.startsWith("* SEARCH") ? response.text.slice(8).trim().split(" ") : []))
    .map(Number)
    .filter((uid) => Number.isSafeInteger(uid) && uid > 0)
    .sort((left, right) => right - left);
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

function fetchedMail(response: ImapResponse, bytes: number): { mail: SessionMail; complete: boolean } | null {
  const uid = /[ (]UID (\d+)/u.exec(response.text);
  const raw = response.literals[0];
  if (!uid || !raw || !response.text.includes("BODY[]")) return null;
  const content = readMail(raw, { truncated: raw.length >= bytes });
  return {
    complete: content.complete,
    mail: {
      uid: Number(uid[1]),
      messageId: content.messageId,
      from: content.from,
      subject: content.subject,
      receivedAt: receivedAt(response.text, content.date),
      verified:
        content.oneSender &&
        resultsAboveSender(content.headerText) &&
        mailSenderVerified(content.headerText, content.from.address, GMAIL_AUTH_SERVER),
      text: content.text,
      ...(content.cut || !content.complete ? { truncated: true } : {}),
    },
  };
}

export function newestFirst(mails: readonly SessionMail[]): SessionMail[] {
  return mails.toSorted((left, right) => right.receivedAt.localeCompare(left.receivedAt) || right.uid - left.uid);
}

export class GmailSession {
  readonly #connection: ImapConnection;
  readonly #stream: Duplex;
  readonly #commandMs: number;
  #inboxOnly = false;

  private constructor(stream: Duplex, commandMs: number) {
    this.#stream = stream;
    this.#connection = new ImapConnection(stream);
    this.#commandMs = commandMs;
  }

  static readonly open = Effect.fn("GmailSession.open")(function* (
    connect: GmailConnect,
    signIn: GmailSignIn,
    timeouts: GmailTimeouts = {},
    opened: (session: GmailSession) => void = () => undefined,
  ) {
    const stream = yield* Effect.try({ try: connect, catch: gmailUnreachable });
    const session = new GmailSession(stream, timeouts.commandMs ?? COMMAND_TIMEOUT_MS);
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
    timeoutMs: number = this.#commandMs,
  ): Effect.Effect<A, GmailFailure> {
    return Effect.tryPromise({
      try: (signal) => ask(AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])),
      catch: gmailUnreachable,
    });
  }

  #command(command: string, timeoutMs?: number): Effect.Effect<ImapResult, GmailFailure> {
    return this.#ask((signal) => this.#connection.command(command, signal), timeoutMs);
  }

  readonly #accepted = Effect.fn("GmailSession.accepted")(function* (
    this: GmailSession,
    command: string,
    timeoutMs?: number,
  ) {
    const result = yield* this.#command(command, timeoutMs);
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
    const text = query.replace(CONTROL_CHARACTERS, " ").trim();
    const uids = foundUids(yield* ASCII_ONLY.test(text) ? this.#searchAscii(text) : this.#searchUtf8(text));
    return uids.slice(0, limit);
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
    detail: GmailDetail = "full",
  ) {
    const mails: SessionMail[] = [];
    for (let start = 0; start < uids.length; start += GMAIL_FETCH_BATCH) {
      const batch = uids.slice(start, start + GMAIL_FETCH_BATCH);
      const found = yield* this.#fetch(batch, detail === "preview" ? PREVIEW_BYTES : FIRST_BYTES);
      for (const { mail, complete } of found) {
        if (complete || detail === "preview") {
          mails.push(mail);
          continue;
        }
        const [whole] = yield* this.#fetch([mail.uid], LARGE_BYTES);
        mails.push(whole?.mail ?? mail);
      }
    }
    return mails;
  });

  readonly #fetch = Effect.fn("GmailSession.fetch")(function* (
    this: GmailSession,
    uids: readonly number[],
    bytes: number,
  ) {
    const responses = yield* this.#accepted(`UID FETCH ${uids.join(",")} (UID INTERNALDATE BODY.PEEK[]<0.${bytes}>)`);
    return responses.flatMap((response) => {
      const found = fetchedMail(response, bytes);
      return found && uids.includes(found.mail.uid) ? [found] : [];
    });
  });
}
