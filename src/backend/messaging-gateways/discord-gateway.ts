import { type DynamicRecord, isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import WebSocket from "ws";
import { GatewayHttpError, type GatewayReplyPlace, type InboundMessage } from "./gateway-driver";
import { failureOf, requestJson, sendWithRateRetry } from "./gateway-http";
import type { GatewayClock } from "./gateway-timing";
import { LoopingDriver } from "./looping-driver";
import { socketClosed } from "./socket-session";

const DISCORD_API_BASE = "https://discord.com/api/v10";
const GATEWAY_QUERY = "?v=10&encoding=json";
const INTENTS = (1 << 9) | (1 << 12) | (1 << 15);
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const FATAL_CLOSE: Readonly<Record<number, "token" | "intent">> = {
  4004: "token",
  4010: "intent",
  4011: "intent",
  4012: "intent",
  4013: "intent",
  4014: "intent",
};
const NEW_SESSION_CLOSE: ReadonlySet<number> = new Set([4007, 4009]);
const RECONNECT_CLOSE = 4900;
const INVALID_SESSION_CLOSE = 4901;
const PLANNED_CLOSE: ReadonlySet<number> = new Set([1000, RECONNECT_CLOSE, INVALID_SESSION_CLOSE]);

interface DiscordCursor {
  sessionId: string;
  sequence: number;
  resumeUrl: string;
}

export interface DiscordGatewayOptions {
  token: string;
  clock: GatewayClock;
  apiBase?: string;
}

function parseCursor(cursor: string | null): DiscordCursor | null {
  if (!cursor) return null;
  try {
    const value = JSON.parse(cursor);
    if (isDynamicRecord(value) && isString(value.sessionId) && isNumber(value.sequence) && isString(value.resumeUrl))
      return { sessionId: value.sessionId, sequence: value.sequence, resumeUrl: value.resumeUrl };
  } catch {
    return null;
  }
  return null;
}

function discordInbound(message: DynamicRecord, selfId: string | null): InboundMessage | null {
  const author = message.author;
  if (!isDynamicRecord(author) || !isString(author.id) || !isString(message.id) || !isString(message.channel_id))
    return null;
  const isDirect = !isString(message.guild_id);
  const name = isString(author.global_name)
    ? author.global_name
    : isString(author.username)
      ? author.username
      : author.id;
  return {
    key: `message:${message.id}`,
    chatId: message.channel_id,
    threadKey: "",
    replyTo: message.id,
    senderId: author.id,
    senderName: name,
    chatName: isDirect ? name : message.channel_id,
    isDirect,
    fromBot: author.bot === true || author.id === selfId,
    text: isString(message.content) ? message.content : "",
  };
}

export class DiscordGateway extends LoopingDriver {
  readonly platform = "discord" as const;
  readonly #token: string;
  readonly #apiBase: string;
  readonly #gatewayOverride: boolean;
  #selfId: string | null = null;
  #socket: WebSocket | null = null;

  constructor(options: DiscordGatewayOptions) {
    super(options.clock);
    this.#token = options.token;
    this.#apiBase = options.apiBase ?? DISCORD_API_BASE;
    this.#gatewayOverride = options.apiBase !== undefined;
  }

  async #rest(path: string, method: "GET" | "POST", body?: unknown, signal?: AbortSignal) {
    const response = await requestJson(`${this.#apiBase}${path}`, {
      method,
      headers: { authorization: `Bot ${this.#token}` },
      ...(body === undefined ? {} : { body }),
      ...(signal ? { signal } : {}),
    });
    if (response.status >= 200 && response.status < 300) return response.body;
    throw failureOf(response, response.body.retry_after);
  }

  protected override onWake(): void {
    this.#socket?.terminate();
  }

  protected override onStop(): void {
    this.#socket?.close(1000);
  }

  #saveCursor(cursor: DiscordCursor | null): Promise<void> {
    return this.deliver([], cursor ? JSON.stringify(cursor) : null);
  }

  #resumeAllowed(url: string): boolean {
    if (this.#gatewayOverride) return url.startsWith("ws://127.0.0.1") || url.startsWith("ws://localhost");
    return url.startsWith("wss://") && new URL(url).hostname.endsWith(".discord.gg");
  }

  protected async session(signal: AbortSignal): Promise<void> {
    const saved = parseCursor(this.cursor);
    const resume = saved && this.#resumeAllowed(saved.resumeUrl) ? saved : null;
    let url: string;
    if (resume) url = resume.resumeUrl;
    else {
      const gateway = await this.#rest("/gateway/bot", "GET", undefined, signal);
      if (!isString(gateway.url) || !this.#resumeAllowed(gateway.url)) throw new GatewayHttpError("server");
      url = gateway.url;
    }
    const socket = new WebSocket(`${url}/${GATEWAY_QUERY}`, { maxPayload: MAX_FRAME_BYTES, handshakeTimeout: 15_000 });
    this.#socket = socket;
    let cursor: DiscordCursor | null = resume;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let acked = true;
    let queue = Promise.resolve();
    let failed = false;
    const sendFrame = (op: number, d: unknown) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ op, d }));
    };
    const handle = async (frame: DynamicRecord) => {
      if (isNumber(frame.s) && cursor) cursor = { ...cursor, sequence: frame.s };
      if (frame.op === 10 && isDynamicRecord(frame.d) && isNumber(frame.d.heartbeat_interval)) {
        const interval = frame.d.heartbeat_interval;
        heartbeat = setInterval(() => {
          if (!acked) {
            socket.terminate();
            return;
          }
          acked = false;
          sendFrame(1, cursor?.sequence ?? null);
        }, interval);
        if (resume) sendFrame(6, { token: this.#token, session_id: resume.sessionId, seq: resume.sequence });
        else
          sendFrame(2, {
            token: this.#token,
            intents: INTENTS,
            properties: { os: process.platform, browser: "marion-agent", device: "marion-agent" },
          });
        return;
      }
      if (frame.op === 11) {
        acked = true;
        return;
      }
      if (frame.op === 1) {
        sendFrame(1, cursor?.sequence ?? null);
        return;
      }
      if (frame.op === 7) {
        socket.close(RECONNECT_CLOSE);
        return;
      }
      if (frame.op === 9) {
        if (frame.d !== true) {
          cursor = null;
          await this.#saveCursor(null);
        }
        socket.close(INVALID_SESSION_CLOSE);
        return;
      }
      if (frame.op !== 0 || !isDynamicRecord(frame.d)) return;
      if (frame.t === "READY") {
        const user = isDynamicRecord(frame.d.user) ? frame.d.user : {};
        this.#selfId = isString(user.id) ? user.id : null;
        if (isString(frame.d.session_id) && isString(frame.d.resume_gateway_url) && isNumber(frame.s))
          cursor = { sessionId: frame.d.session_id, sequence: frame.s, resumeUrl: frame.d.resume_gateway_url };
        await this.#saveCursor(cursor);
        this.connected();
        return;
      }
      if (frame.t === "RESUMED") {
        this.connected();
        await this.#saveCursor(cursor);
        return;
      }
      if (frame.t === "MESSAGE_CREATE") {
        const inbound = discordInbound(frame.d, this.#selfId);
        await this.deliver(inbound ? [inbound] : [], cursor ? JSON.stringify(cursor) : null);
        return;
      }
      if (cursor) await this.#saveCursor(cursor);
    };
    socket.on("message", (data) => {
      let frame: unknown;
      try {
        frame = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!isDynamicRecord(frame)) return;
      queue = queue
        .then(() => (failed ? undefined : handle(frame)))
        .catch(() => {
          failed = true;
          socket.terminate();
        });
    });
    let newSession = false;
    try {
      await socketClosed(socket, signal, PLANNED_CLOSE, (code) => {
        newSession = NEW_SESSION_CLOSE.has(code);
        return FATAL_CLOSE[code] ?? null;
      });
    } finally {
      if (heartbeat) clearInterval(heartbeat);
      this.#socket = null;
      await queue;
      if (newSession) await this.#saveCursor(null);
    }
  }

  async send(place: GatewayReplyPlace, text: string) {
    return sendWithRateRetry(this.clock, this.stopSignal, async () => {
      await this.#rest(`/channels/${encodeURIComponent(place.chatId)}/messages`, "POST", {
        content: text,
        allowed_mentions: { parse: [] },
        ...(place.replyTo ? { message_reference: { message_id: place.replyTo, fail_if_not_exists: false } } : {}),
      });
    });
  }

  async test() {
    try {
      const me = await this.#rest("/users/@me", "GET");
      return { ok: true as const, accountName: isString(me.username) ? me.username : null };
    } catch (error) {
      return { ok: false as const, reason: error instanceof GatewayHttpError ? error.reason : ("network" as const) };
    }
  }
}
