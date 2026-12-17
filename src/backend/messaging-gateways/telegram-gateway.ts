import { type DynamicRecord, isDynamicRecord, isNumber, isString } from "@marion/contracts/runtime-values";
import { GatewayHttpError, type GatewayReplyPlace, type InboundMessage } from "./gateway-driver";
import { failureOf, requestJson, sendWithRateRetry } from "./gateway-http";
import type { GatewayClock } from "./gateway-timing";
import { LoopingDriver } from "./looping-driver";

export const TELEGRAM_API_BASE = "https://api.telegram.org";
const POLL_SECONDS = 25;

export interface TelegramGatewayOptions {
  token: string;
  clock: GatewayClock;
  apiBase?: string;
  pollSeconds?: number;
}

function personName(user: DynamicRecord): string {
  const parts = [user.first_name, user.last_name].filter(isString);
  if (parts.length > 0) return parts.join(" ");
  return isString(user.username) ? user.username : String(user.id ?? "");
}

export function telegramInbound(update: DynamicRecord): InboundMessage | null {
  const message = update.message;
  if (!isNumber(update.update_id) || !isDynamicRecord(message)) return null;
  const from = message.from;
  const chat = message.chat;
  if (!isDynamicRecord(from) || !isDynamicRecord(chat) || !isNumber(from.id) || !isNumber(chat.id)) return null;
  const text = isString(message.text) ? message.text : isString(message.caption) ? message.caption : "";
  const isDirect = chat.type === "private";
  const topic = isNumber(message.message_thread_id) ? String(message.message_thread_id) : "";
  return {
    key: `update:${update.update_id}`,
    chatId: String(chat.id),
    threadKey: topic,
    replyTo: isNumber(message.message_id) ? String(message.message_id) : null,
    senderId: String(from.id),
    senderName: personName(from),
    chatName: isString(chat.title) ? chat.title : personName(from),
    isDirect,
    fromBot: from.is_bot === true,
    text,
  };
}

export class TelegramGateway extends LoopingDriver {
  readonly platform = "telegram" as const;
  readonly #token: string;
  readonly #apiBase: string;
  readonly #pollSeconds: number;

  constructor(options: TelegramGatewayOptions) {
    super(options.clock);
    this.#token = options.token;
    this.#apiBase = options.apiBase ?? TELEGRAM_API_BASE;
    this.#pollSeconds = options.pollSeconds ?? POLL_SECONDS;
  }

  async #call(method: string, body: DynamicRecord, signal?: AbortSignal, timeoutMs?: number) {
    const response = await requestJson(`${this.#apiBase}/bot${this.#token}/${method}`, {
      body,
      ...(signal ? { signal } : {}),
      ...(timeoutMs ? { timeoutMs } : {}),
    });
    if (response.status === 200 && response.body.ok === true) return response.body.result;
    const parameters = isDynamicRecord(response.body.parameters) ? response.body.parameters : {};
    throw failureOf(
      { ...response, status: isNumber(response.body.error_code) ? response.body.error_code : response.status },
      parameters.retry_after,
    );
  }

  protected async session(signal: AbortSignal): Promise<void> {
    await this.#call("getMe", {}, signal);
    this.connected();
    while (!signal.aborted) {
      const offset = this.cursor === null ? undefined : Number(this.cursor);
      const result = await this.#call(
        "getUpdates",
        {
          timeout: this.#pollSeconds,
          allowed_updates: ["message"],
          ...(offset !== undefined && Number.isFinite(offset) ? { offset } : {}),
        },
        signal,
        (this.#pollSeconds + 15) * 1000,
      );
      if (!Array.isArray(result)) throw new GatewayHttpError("server");
      const updates = result.filter(isDynamicRecord);
      if (updates.length === 0) continue;
      const last = Math.max(...updates.map((update) => (isNumber(update.update_id) ? update.update_id : 0)));
      const messages = updates.flatMap((update) => {
        const inbound = telegramInbound(update);
        return inbound ? [inbound] : [];
      });
      await this.deliver(messages, String(last + 1));
    }
  }

  async send(place: GatewayReplyPlace, text: string) {
    const replyTo = place.replyTo === null ? null : Number(place.replyTo);
    const topic = place.threadKey ? Number(place.threadKey) : null;
    return sendWithRateRetry(this.clock, this.stopSignal, async () => {
      await this.#call("sendMessage", {
        chat_id: place.chatId,
        text,
        ...(topic !== null && Number.isFinite(topic) ? { message_thread_id: topic } : {}),
        ...(replyTo !== null && Number.isFinite(replyTo)
          ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } }
          : {}),
      });
    });
  }

  async test() {
    try {
      const me = await this.#call("getMe", {});
      return {
        ok: true as const,
        accountName: isDynamicRecord(me) && isString(me.username) ? `@${me.username}` : null,
      };
    } catch (error) {
      return { ok: false as const, reason: error instanceof GatewayHttpError ? error.reason : ("network" as const) };
    }
  }
}
