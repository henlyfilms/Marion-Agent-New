import type { GatewayErrorReason, GatewayPlatform, GatewayState } from "@marion/contracts/ipc";
import type { GatewayClock } from "./gateway-timing";

export interface InboundMessage {
  key: string;
  chatId: string;
  threadKey: string;
  replyTo: string | null;
  senderId: string;
  senderName: string;
  chatName: string;
  isDirect: boolean;
  fromBot: boolean;
  text: string;
  unverified?: true;
}

export interface GatewayReplyPlace {
  chatId: string;
  threadKey: string;
  replyTo: string | null;
}

export type GatewaySendResult = { sent: true } | { sent: false; reason: GatewayErrorReason };

export interface GatewaySink {
  receive(messages: readonly InboundMessage[], cursor: string | null): Promise<void>;
  state(state: GatewayState, reason: GatewayErrorReason | null): void;
}

export interface GatewayDriver {
  readonly platform: GatewayPlatform;
  start(sink: GatewaySink, cursor: string | null): void;
  wake(): void;
  stop(): Promise<void>;
  send(place: GatewayReplyPlace, text: string): Promise<GatewaySendResult>;
  test(): Promise<{ ok: true; accountName: string | null } | { ok: false; reason: GatewayErrorReason }>;
}

export interface GatewayDriverContext {
  secrets: Readonly<Record<string, string>>;
  fields: Readonly<Record<string, string>>;
  clock: GatewayClock;
}

export class GatewayHttpError extends Error {
  readonly reason: GatewayErrorReason;
  readonly retryAfterMs: number | null;

  constructor(reason: GatewayErrorReason, retryAfterMs: number | null = null) {
    super(`gateway request failed: ${reason}`);
    this.reason = reason;
    this.retryAfterMs = retryAfterMs;
  }
}

export function reasonOf(error: unknown): GatewayErrorReason {
  return error instanceof GatewayHttpError ? error.reason : "network";
}

export function statusReason(status: number): GatewayErrorReason {
  if (status === 401 || status === 403 || status === 404) return "token";
  if (status === 409) return "conflict";
  if (status === 429) return "rate";
  if (status >= 500) return "server";
  return "refused";
}
