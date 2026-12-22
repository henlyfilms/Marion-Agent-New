import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import WebSocket from "ws";
import { GatewayHttpError, type GatewayReplyPlace, type InboundMessage } from "./gateway-driver";
import { failureOf, requestJson, sendWithRateRetry } from "./gateway-http";
import type { GatewayClock } from "./gateway-timing";
import { LoopingDriver } from "./looping-driver";
import { socketClosed, terminateWhenSilent } from "./socket-session";

const SLACK_API_BASE = "https://slack.com/api";
const PING_MS = 15_000;
const MAX_FRAME_BYTES = 1024 * 1024;
const NORMAL_CLOSE: ReadonlySet<number> = new Set([1000]);
const PLAIN_SUBTYPES: ReadonlySet<string> = new Set(["file_share", "thread_broadcast"]);

export interface SlackGatewayOptions {
  appToken: string;
  botToken: string;
  clock: GatewayClock;
  apiBase?: string;
  pingMs?: number;
}

function slackInbound(payload: DynamicRecord, botUserId: string | null): InboundMessage | null {
  const event = payload.event;
  if (!isDynamicRecord(event) || (event.type !== "message" && event.type !== "app_mention")) return null;
  if (isString(event.subtype) && !PLAIN_SUBTYPES.has(event.subtype)) return null;
  if (!isString(event.user) || !isString(event.channel) || !isString(event.ts)) return null;
  const isDirect = event.channel_type === "im";
  const fromBot = isString(event.bot_id) || event.user === botUserId;
  return {
    key: `message:${event.channel}:${event.ts}`,
    chatId: event.channel,
    threadKey: isString(event.thread_ts) ? event.thread_ts : isDirect ? "" : event.ts,
    replyTo: null,
    senderId: event.user,
    senderName: isString(event.user_name) ? event.user_name : event.user,
    chatName: isDirect ? event.user : event.channel,
    isDirect,
    fromBot,
    text: isString(event.text) ? event.text : "",
  };
}

export class SlackGateway extends LoopingDriver {
  readonly platform = "slack" as const;
  readonly #appToken: string;
  readonly #botToken: string;
  readonly #apiBase: string;
  readonly #pingMs: number;
  #botUserId: string | null = null;
  #socket: WebSocket | null = null;
  readonly #names = new Map<string, string>();

  constructor(options: SlackGatewayOptions) {
    super(options.clock);
    this.#appToken = options.appToken;
    this.#botToken = options.botToken;
    this.#apiBase = options.apiBase ?? SLACK_API_BASE;
    this.#pingMs = options.pingMs ?? PING_MS;
  }

  async #call(method: string, token: string, body: DynamicRecord, signal?: AbortSignal) {
    const response = await requestJson(`${this.#apiBase}/${method}`, {
      headers: { authorization: `Bearer ${token}` },
      body,
      ...(signal ? { signal } : {}),
    });
    if (response.status === 200 && response.body.ok === true) return response.body;
    if (response.body.error === "ratelimited") throw failureOf({ ...response, status: 429 });
    if (
      response.status === 200 &&
      isString(response.body.error) &&
      ["invalid_auth", "not_authed", "account_inactive", "token_revoked", "missing_scope"].includes(response.body.error)
    )
      throw new GatewayHttpError("token");
    throw failureOf(response.status === 200 ? { ...response, status: 400 } : response);
  }

  protected override onWake(): void {
    this.#socket?.terminate();
  }

  protected override onStop(): void {
    this.#socket?.terminate();
  }

  protected async session(signal: AbortSignal): Promise<void> {
    const auth = await this.#call("auth.test", this.#botToken, {}, signal);
    this.#botUserId = isString(auth.user_id) ? auth.user_id : null;
    const opened = await this.#call("apps.connections.open", this.#appToken, {}, signal);
    if (!isString(opened.url)) throw new GatewayHttpError("server");
    const socket = new WebSocket(opened.url, { maxPayload: MAX_FRAME_BYTES, handshakeTimeout: 15_000 });
    this.#socket = socket;
    let queue = Promise.resolve();
    socket.on("message", (data) => {
      queue = queue.then(() => this.#frame(socket, data.toString())).catch(() => socket.terminate());
    });
    const stopPings = terminateWhenSilent(socket, this.#pingMs);
    try {
      await socketClosed(socket, signal, NORMAL_CLOSE, (code) => (code === 4001 ? "token" : null));
    } finally {
      stopPings();
      this.#socket = null;
      await queue;
    }
  }

  async #frame(socket: WebSocket, text: string): Promise<void> {
    let frame: unknown;
    try {
      frame = JSON.parse(text);
    } catch {
      return;
    }
    if (!isDynamicRecord(frame)) return;
    if (frame.type === "hello") {
      this.connected();
      return;
    }
    if (frame.type === "disconnect") {
      socket.close(1000);
      return;
    }
    if (!isString(frame.envelope_id)) return;
    if (frame.type === "events_api" && isDynamicRecord(frame.payload)) {
      const inbound = slackInbound(frame.payload, this.#botUserId);
      await this.deliver(inbound ? [await this.#named(inbound)] : [], null);
    }
    socket.send(JSON.stringify({ envelope_id: frame.envelope_id }));
  }

  async #named(inbound: InboundMessage): Promise<InboundMessage> {
    const known = this.#names.get(inbound.senderId);
    if (known) return { ...inbound, senderName: known, chatName: inbound.isDirect ? known : inbound.chatName };
    try {
      const info = await this.#call("users.info", this.#botToken, { user: inbound.senderId });
      const user = isDynamicRecord(info.user) ? info.user : {};
      const profile = isDynamicRecord(user.profile) ? user.profile : {};
      const name = [profile.display_name, profile.real_name, user.name].find(
        (value): value is string => isString(value) && value.trim().length > 0,
      );
      if (!name) return inbound;
      this.#names.set(inbound.senderId, name);
      return { ...inbound, senderName: name, chatName: inbound.isDirect ? name : inbound.chatName };
    } catch {
      return inbound;
    }
  }

  async send(place: GatewayReplyPlace, text: string) {
    return sendWithRateRetry(this.clock, this.stopSignal, async () => {
      await this.#call("chat.postMessage", this.#botToken, {
        channel: place.chatId,
        text,
        ...(place.threadKey ? { thread_ts: place.threadKey } : {}),
      });
    });
  }

  async test() {
    try {
      const auth = await this.#call("auth.test", this.#botToken, {});
      await this.#call("apps.connections.open", this.#appToken, {});
      return { ok: true as const, accountName: isString(auth.team) ? auth.team : null };
    } catch (error) {
      return { ok: false as const, reason: error instanceof GatewayHttpError ? error.reason : ("network" as const) };
    }
  }
}
