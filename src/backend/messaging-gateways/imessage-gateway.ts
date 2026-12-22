import { DatabaseSync } from "node:sqlite";
import type { GatewayErrorReason } from "@marion/contracts/ipc";
import { isNumber, isString } from "@marion/contracts/runtime-values";
import {
  GatewayHttpError,
  type GatewayReplyPlace,
  type GatewaySendResult,
  type InboundMessage,
} from "./gateway-driver";
import type { GatewayClock } from "./gateway-timing";
import { LoopingDriver } from "./looping-driver";

const POLL_MS = 3_000;
const BATCH = 100;
const LOCK_WAIT_MS = 250;
const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;
const FIRST_REACTION_TYPE = 1_000;
const STREAM_MARKER = Buffer.from("NSString");

export interface IMessageSendPort {
  send(recipient: string, text: string): Promise<void>;
}

export interface IMessageGatewayOptions {
  databasePath: string;
  sender: IMessageSendPort;
  clock: GatewayClock;
  pollMs?: number;
}

function attributedBodyText(blob: Uint8Array): string {
  const bytes = Buffer.from(blob);
  const marker = bytes.indexOf(STREAM_MARKER);
  if (marker < 0) return "";
  let at = marker + STREAM_MARKER.length;
  while (at < bytes.length && bytes[at] !== 0x2b) at += 1;
  at += 1;
  if (at >= bytes.length) return "";
  let length = bytes[at] ?? 0;
  at += 1;
  if (length === 0x81) {
    length = bytes.readUInt16LE(at);
    at += 2;
  } else if (length === 0x82) {
    length = bytes.readUInt32LE(at);
    at += 4;
  }
  return bytes.subarray(at, Math.min(bytes.length, at + length)).toString("utf8");
}

function accessDenied(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  const text = `${error.message} ${"code" in error ? String(error.code) : ""}`;
  return /authorization denied|operation not permitted|unable to open|EPERM|EACCES|SQLITE_CANTOPEN|SQLITE_AUTH/iu.test(
    text,
  );
}

function locked(error: unknown): boolean {
  if (!(error instanceof Error) || !("errcode" in error) || !isNumber(error.errcode)) return false;
  const code = error.errcode & 0xff;
  return code === SQLITE_BUSY || code === SQLITE_LOCKED;
}

function readFailure(error: unknown): GatewayErrorReason {
  if (locked(error)) return "server";
  return accessDenied(error) ? "access" : "mailbox";
}

function hasReactionColumn(db: DatabaseSync): boolean {
  return db
    .prepare("PRAGMA table_info(message)")
    .all()
    .some((column) => column.name === "associated_message_type");
}

export class IMessageGateway extends LoopingDriver {
  readonly platform = "imessage" as const;
  readonly #databasePath: string;
  readonly #sender: IMessageSendPort;
  readonly #pollMs: number;

  constructor(options: IMessageGatewayOptions) {
    super(options.clock);
    this.#databasePath = options.databasePath;
    this.#sender = options.sender;
    this.#pollMs = options.pollMs ?? POLL_MS;
  }

  #open(): DatabaseSync {
    try {
      return new DatabaseSync(this.#databasePath, { readOnly: true, timeout: LOCK_WAIT_MS });
    } catch (error) {
      throw new GatewayHttpError(readFailure(error));
    }
  }

  #read<T>(read: (db: DatabaseSync) => T): T {
    const db = this.#open();
    try {
      return read(db);
    } catch (error) {
      throw new GatewayHttpError(readFailure(error));
    } finally {
      db.close();
    }
  }

  protected async session(signal: AbortSignal): Promise<void> {
    let cursor = this.cursor === null ? null : Number(this.cursor);
    if (cursor === null || !Number.isFinite(cursor)) {
      const newest = this.#read((db) => db.prepare("SELECT COALESCE(MAX(ROWID), 0) AS id FROM message").get());
      cursor = isNumber(newest?.id) ? newest.id : 0;
      await this.deliver([], String(cursor));
    }
    const reactionType = this.#read(hasReactionColumn) ? "COALESCE(m.associated_message_type, 0)" : "0";
    this.connected();
    while (!signal.aborted) {
      const from: number = cursor;
      const rows = this.#read((db) =>
        db
          .prepare(
            `SELECT m.ROWID AS id, m.guid AS guid, m.text AS text, m.attributedBody AS body, m.is_from_me AS mine,
               h.id AS handle, c.chat_identifier AS chat, c.display_name AS chatName, c.style AS style,
               ${reactionType} AS reaction
             FROM message m
             LEFT JOIN handle h ON h.ROWID = m.handle_id
             LEFT JOIN chat_message_join j ON j.message_id = m.ROWID
             LEFT JOIN chat c ON c.ROWID = j.chat_id
             WHERE m.ROWID > ? ORDER BY m.ROWID LIMIT ${BATCH}`,
          )
          .all(from),
      );
      if (rows.length > 0) {
        const messages: InboundMessage[] = [];
        let last: number = from;
        for (const row of rows) {
          if (!isNumber(row.id)) continue;
          last = Math.max(last, row.id);
          if (row.mine === 1 || !isString(row.handle)) continue;
          if (isNumber(row.reaction) && row.reaction >= FIRST_REACTION_TYPE) continue;
          const text = isString(row.text)
            ? row.text
            : row.body instanceof Uint8Array
              ? attributedBodyText(row.body)
              : "";
          const group = row.style === 43;
          const chat = isString(row.chat) ? row.chat : row.handle;
          messages.push({
            key: `message:${isString(row.guid) ? row.guid : row.id}`,
            chatId: group ? chat : row.handle,
            threadKey: "",
            replyTo: null,
            senderId: row.handle,
            senderName: row.handle,
            chatName: group && isString(row.chatName) && row.chatName ? row.chatName : row.handle,
            isDirect: !group,
            fromBot: false,
            text,
          });
        }
        await this.deliver(messages, String(last));
        cursor = last;
        if (rows.length === BATCH) continue;
      }
      await this.clock.sleep(this.#pollMs, signal);
    }
  }

  async send(place: GatewayReplyPlace, text: string): Promise<GatewaySendResult> {
    if (place.chatId.startsWith("chat")) return { sent: false, reason: "refused" };
    try {
      await this.#sender.send(place.chatId, text);
      return { sent: true };
    } catch {
      return { sent: false, reason: "refused" };
    }
  }

  async test() {
    try {
      this.#read((db) => db.prepare("SELECT 1 FROM message LIMIT 1").get());
      return { ok: true as const, accountName: null };
    } catch (error) {
      return { ok: false as const, reason: error instanceof GatewayHttpError ? error.reason : ("access" as const) };
    }
  }
}
