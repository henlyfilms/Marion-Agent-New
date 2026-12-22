import type { Duplex } from "node:stream";
import { connect as connectTls } from "node:tls";
import { isDynamicRecord, isNumber } from "@marion/contracts/runtime-values";
import {
  GatewayHttpError,
  type GatewayReplyPlace,
  type GatewaySendResult,
  type InboundMessage,
} from "./gateway-driver";
import type { GatewayClock } from "./gateway-timing";
import { ImapConnection, type ImapResponse, imapQuote } from "./imap-client";
import { LoopingDriver } from "./looping-driver";
import { mailSenderVerified } from "./mail-auth";
import { mailAddress, mailText } from "./mail-text";

const IDLE_MS = 25 * 60_000;
const POLL_MS = 60_000;
const CONNECT_TIMEOUT_MS = 20_000;
const COMMAND_TIMEOUT_MS = 60_000;
const FETCH_BATCH = 20;
const BODY_BYTES = 20_000;
const HEADER_FIELDS = "(FROM SUBJECT MESSAGE-ID CONTENT-TYPE CONTENT-TRANSFER-ENCODING AUTHENTICATION-RESULTS)";

export interface ImapSettings {
  host: string;
  port: number;
  user: string;
  password: string;
  mailbox: string;
  authServer: string;
}

export type ImapConnect = (settings: ImapSettings) => Duplex;

export interface ImapGatewayOptions {
  settings: ImapSettings;
  clock: GatewayClock;
  connect?: ImapConnect;
  idleMs?: number;
  pollMs?: number;
  commandTimeoutMs?: number;
}

interface ImapCursor {
  uidValidity: number;
  lastUid: number;
}

interface ImapMailbox {
  idle: boolean;
  uidValidity: number;
  uidNext: number;
}

const tlsConnect: ImapConnect = (settings) =>
  connectTls({ host: settings.host, port: settings.port, servername: settings.host, rejectUnauthorized: true });

function parseCursor(cursor: string | null): ImapCursor | null {
  if (!cursor) return null;
  try {
    const value = JSON.parse(cursor);
    return isDynamicRecord(value) && isNumber(value.uidValidity) && isNumber(value.lastUid)
      ? { uidValidity: value.uidValidity, lastUid: value.lastUid }
      : null;
  } catch {
    return null;
  }
}

function code(untagged: readonly ImapResponse[], name: string): number | null {
  for (const response of untagged) {
    const match = new RegExp(`\\[${name} (\\d+)\\]`, "u").exec(response.text);
    if (match) return Number(match[1]);
  }
  return null;
}

function fetchedMail(response: ImapResponse): { uid: number; header: string; body: string } | null {
  const uid = /\bUID (\d+)/u.exec(response.text);
  if (!uid) return null;
  let header = "";
  let body = "";
  const segments = response.text.split("\u0000");
  for (let index = 1; index < segments.length; index += 1) {
    const literal = response.literals[Number.parseInt(segments[index] ?? "", 10)];
    const before = segments[index - 1] ?? "";
    const item = before.slice(before.lastIndexOf("BODY["));
    if (!literal) continue;
    if (item.includes("HEADER")) header = literal.toString("utf8");
    else if (item.includes("TEXT")) body = literal.toString("utf8");
  }
  return { uid: Number(uid[1]), header, body };
}

export class ImapGateway extends LoopingDriver {
  readonly platform = "email" as const;
  readonly #settings: ImapSettings;
  readonly #connect: ImapConnect;
  readonly #idleMs: number;
  readonly #pollMs: number;
  readonly #commandTimeoutMs: number;
  #connection: ImapConnection | null = null;

  constructor(options: ImapGatewayOptions) {
    super(options.clock);
    this.#settings = options.settings;
    this.#connect = options.connect ?? tlsConnect;
    this.#idleMs = options.idleMs ?? IDLE_MS;
    this.#pollMs = options.pollMs ?? POLL_MS;
    this.#commandTimeoutMs = options.commandTimeoutMs ?? COMMAND_TIMEOUT_MS;
  }

  protected override onWake(): void {
    this.#connection?.close();
  }

  protected override onStop(): void {
    this.#connection?.close();
  }

  #commandSignal(signal: AbortSignal): AbortSignal {
    return AbortSignal.any([signal, AbortSignal.timeout(this.#commandTimeoutMs)]);
  }

  async #open(signal: AbortSignal): Promise<ImapMailbox & { connection: ImapConnection }> {
    const connection = new ImapConnection(this.#connect(this.#settings));
    try {
      return { connection, ...(await this.#select(connection, signal)) };
    } catch (error) {
      connection.close();
      throw error;
    }
  }

  async #select(connection: ImapConnection, signal: AbortSignal): Promise<ImapMailbox> {
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(CONNECT_TIMEOUT_MS)]);
    const greeting = await connection.next(timeout);
    if (!greeting.text.startsWith("* OK")) throw new GatewayHttpError("server");
    const capability = await connection.command("CAPABILITY", timeout);
    const idle = capability.untagged.some((response) => /\bIDLE\b/u.test(response.text));
    const login = await connection.command(
      `LOGIN ${imapQuote(this.#settings.user)} ${imapQuote(this.#settings.password)}`,
      timeout,
    );
    if (login.status !== "OK") throw new GatewayHttpError("token");
    const selected = await connection.command(`EXAMINE ${imapQuote(this.#settings.mailbox || "INBOX")}`, timeout);
    if (selected.status !== "OK") throw new GatewayHttpError("mailbox");
    const uidValidity = code(selected.untagged, "UIDVALIDITY") ?? 0;
    const uidNext = code(selected.untagged, "UIDNEXT") ?? 1;
    return { idle, uidValidity, uidNext };
  }

  protected async session(signal: AbortSignal): Promise<void> {
    const { connection, idle, uidValidity, uidNext } = await this.#open(signal);
    this.#connection = connection;
    try {
      let cursor = parseCursor(this.cursor);
      if (!cursor || cursor.uidValidity !== uidValidity) {
        cursor = { uidValidity, lastUid: Math.max(0, uidNext - 1) };
        await this.deliver([], JSON.stringify(cursor));
      }
      this.connected();
      while (!signal.aborted) {
        cursor = await this.#fetchNew(connection, cursor, signal);
        if (idle) {
          if (!connection.newMail) await this.#idle(connection, signal);
        } else {
          await this.clock.sleep(this.#pollMs, signal);
          if (!signal.aborted) await connection.command("NOOP", this.#commandSignal(signal));
        }
      }
    } finally {
      if (signal.aborted) connection.logout();
      connection.close();
      this.#connection = null;
    }
  }

  async #fetchNew(connection: ImapConnection, cursor: ImapCursor, signal: AbortSignal): Promise<ImapCursor> {
    connection.clearNewMail();
    const search = await connection.command(`UID SEARCH UID ${cursor.lastUid + 1}:*`, this.#commandSignal(signal));
    if (search.status !== "OK") throw new GatewayHttpError("server");
    const uids = search.untagged
      .flatMap((response) => (response.text.startsWith("* SEARCH") ? response.text.slice(8).trim().split(/\s+/u) : []))
      .map(Number)
      .filter((uid) => Number.isInteger(uid) && uid > cursor.lastUid)
      .sort((left, right) => left - right);
    let next = cursor;
    for (let start = 0; start < uids.length; start += FETCH_BATCH) {
      const batch = uids.slice(start, start + FETCH_BATCH);
      const fetched = await connection.command(
        `UID FETCH ${batch.join(",")} (UID BODY.PEEK[HEADER.FIELDS ${HEADER_FIELDS}] BODY.PEEK[TEXT]<0.${BODY_BYTES}>)`,
        this.#commandSignal(signal),
      );
      if (fetched.status !== "OK") throw new GatewayHttpError("server");
      const mails = fetched.untagged
        .flatMap((response) => {
          const mail = fetchedMail(response);
          return mail ? [mail] : [];
        })
        .sort((left, right) => left.uid - right.uid);
      const messages: InboundMessage[] = mails.map((mail) => {
        const { headers, text } = mailText(mail.header, mail.body);
        const from = mailAddress(headers.get("from"));
        return {
          key: `mail:${next.uidValidity}:${mail.uid}`,
          chatId: from.address,
          threadKey: headers.get("message-id"),
          replyTo: null,
          senderId: from.address,
          senderName: from.name,
          chatName: from.name,
          isDirect: true,
          fromBot: from.address === this.#settings.user.trim().toLowerCase(),
          text,
          ...(mailSenderVerified(mail.header, from.address, this.#settings.authServer) ? {} : { unverified: true }),
        };
      });
      next = { uidValidity: next.uidValidity, lastUid: Math.max(next.lastUid, ...batch) };
      await this.deliver(messages, JSON.stringify(next));
    }
    return next;
  }

  async #idle(connection: ImapConnection, signal: AbortSignal): Promise<void> {
    const tag = await connection.start("IDLE", this.#commandSignal(signal));
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), this.#idleMs);
    const waiting = AbortSignal.any([signal, stop.signal]);
    try {
      while (!connection.newMail) {
        const response = await connection.next(waiting).catch((error: unknown) => {
          if (waiting.aborted && !signal.aborted) return null;
          throw error;
        });
        if (response === null) break;
      }
    } finally {
      clearTimeout(timer);
    }
    if (signal.aborted) return;
    connection.write("DONE");
    const done = await connection.finish(tag, this.#commandSignal(signal));
    if (done.status !== "OK") throw new GatewayHttpError("server");
  }

  async send(_place: GatewayReplyPlace, _text: string): Promise<GatewaySendResult> {
    return { sent: false, reason: "refused" };
  }

  async test() {
    const controller = new AbortController();
    try {
      const opened = await this.#open(controller.signal);
      opened.connection.close();
      return { ok: true as const, accountName: this.#settings.user };
    } catch (error) {
      return { ok: false as const, reason: error instanceof GatewayHttpError ? error.reason : ("network" as const) };
    } finally {
      controller.abort();
    }
  }
}
