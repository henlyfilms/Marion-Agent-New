import {
  GATEWAY_LIMITS,
  GATEWAY_PLAIN_FIELDS,
  GATEWAY_PLATFORMS,
  GATEWAY_SECRET_FIELDS,
  type GatewayAllowedSender,
  type GatewayErrorReason,
  type GatewayPlace,
  type GatewayPlatform,
  type GatewaySenderInput,
  type GatewayState,
  type GatewayTestResult,
  type GatewayView,
  gatewayConnectionId,
  gatewayPlatformOf,
  type SaveGatewayInput,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, registerSecretValue } from "@marion/logging";
import { RoutineInputError } from "@marion/team-client/routine-schedule";
import { OUTSIDE_CHAT_ROUTINE_PREFIX } from "../agent/outside-chat";
import {
  type GatewayDriver,
  type GatewayDriverContext,
  GatewayHttpError,
  type GatewayReplyPlace,
  type InboundMessage,
} from "./gateway-driver";
import type { GatewayStore, InboxRecord } from "./gateway-store";
import { backoffDelay, GATEWAY_BACKOFF, type GatewayClock, SYSTEM_GATEWAY_CLOCK } from "./gateway-timing";
import { GATEWAY_TEXT_LIMITS, splitGatewayText } from "./message-split";

const logger = createMarionLogger("messaging-gateways");

const SWEEP_MS = 1_500;
const HANDOFF_TRIES = 5;
const POST_WAIT_MS = 30_000;
const OPEN_DELIVERY: ReadonlySet<string> = new Set(["queued", "starting", "running"]);
const OUTBOUND: ReadonlySet<GatewayPlatform> = new Set(["telegram", "slack", "discord", "imessage"]);
const PLATFORM_NAMES: Readonly<Record<GatewayPlatform, string>> = {
  telegram: "Telegram",
  slack: "Slack",
  discord: "Discord",
  imessage: "iMessage",
  email: "Mail",
};

function gatewayRoutineId(platform: GatewayPlatform, chatId: string): string {
  return `${OUTSIDE_CHAT_ROUTINE_PREFIX}${platform}:${chatId}`;
}

interface GatewayEnqueueInput {
  agentId: string;
  routineId: string;
  sourceName: string;
  chatTitle: string;
  text: string;
  idempotencyKey: string;
}

interface GatewayDeliveryState {
  agentId: string;
  status: string;
  turnId: string | null;
}

export interface GatewayAgentPort {
  enqueue(input: GatewayEnqueueInput): Promise<string>;
  delivery(deliveryId: string): GatewayDeliveryState | null;
  answer(agentId: string, turnId: string): string | null;
  agentExists(agentId: string): boolean;
  agentLimitable(agentId: string): boolean;
}

export interface GatewayCredentialPort {
  get(connectionId: string): Record<string, string> | null;
  set(connectionId: string, values: Record<string, string>): Promise<void>;
  clear(connectionId: string): Promise<void>;
}

export type GatewayDriverFactory = (platform: GatewayPlatform, context: GatewayDriverContext) => GatewayDriver | null;

export interface MessagingGatewaysOptions {
  store: GatewayStore;
  credentials: GatewayCredentialPort;
  agents: GatewayAgentPort;
  drivers: GatewayDriverFactory;
  changed?: () => void;
  clock?: GatewayClock;
  sweepMs?: number;
}

interface Live {
  driver: GatewayDriver;
  state: GatewayState;
  reason: GatewayErrorReason | null;
  ended: AbortController;
}

type Handoff = "done" | "failed" | "refused";

interface StoredPlace {
  threadKey: string;
  replyTo: string | null;
}

function encodePlace(message: InboundMessage): string {
  return JSON.stringify([message.threadKey, message.replyTo]);
}

function decodePlace(value: string): StoredPlace {
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed) && typeof parsed[0] === "string")
      return { threadKey: parsed[0], replyTo: typeof parsed[1] === "string" ? parsed[1] : null };
  } catch {
    return { threadKey: value, replyTo: null };
  }
  return { threadKey: value, replyTo: null };
}

function cleanText(value: string, limit: number): string {
  return value
    .replace(/[\r\n\t]+/gu, " ")
    .trim()
    .slice(0, limit);
}

export class MessagingGateways {
  readonly #store: GatewayStore;
  readonly #credentials: GatewayCredentialPort;
  readonly #agents: GatewayAgentPort;
  readonly #drivers: GatewayDriverFactory;
  readonly #changed: () => void;
  readonly #clock: GatewayClock;
  readonly #sweepMs: number;
  readonly #live = new Map<GatewayPlatform, Live>();
  readonly #restarts = new Map<GatewayPlatform, Promise<void>>();
  readonly #liveWaiters = new Set<(platform: GatewayPlatform) => void>();
  readonly #ending = new AbortController();
  readonly #retryAt = new Map<string, number>();
  readonly #retries = new Map<string, number>();
  #sweepTimer: ReturnType<typeof setInterval> | null = null;
  #sweeping: Promise<void> | null = null;
  #sweepAgain = false;
  #stopped = false;

  constructor(options: MessagingGatewaysOptions) {
    this.#store = options.store;
    this.#credentials = options.credentials;
    this.#agents = options.agents;
    this.#drivers = options.drivers;
    this.#changed = options.changed ?? (() => {});
    this.#clock = options.clock ?? SYSTEM_GATEWAY_CLOCK;
    this.#sweepMs = options.sweepMs ?? SWEEP_MS;
  }

  #now(): string {
    return new Date(this.#clock.now()).toISOString();
  }

  start(): void {
    const now = this.#now();
    for (const platform of GATEWAY_PLATFORMS) this.#store.ensure(platform, now);
    for (const record of this.#store.open())
      if (record.status === "sending")
        this.#store.update(
          record.connectionId,
          record.key,
          { status: "answered", sentParts: record.sentParts + 1 },
          now,
        );
    for (const platform of GATEWAY_PLATFORMS) this.#restart(platform);
    this.#sweepTimer = setInterval(() => this.sweep(), this.#sweepMs);
    this.#sweepTimer.unref?.();
    this.sweep();
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    this.#ending.abort();
    if (this.#sweepTimer) clearInterval(this.#sweepTimer);
    this.#sweepTimer = null;
    await Promise.all([...this.#live.keys()].map((platform) => this.#stopLive(platform)));
    await Promise.all(this.#restarts.values());
    await this.#sweeping;
  }

  wake(): void {
    for (const live of this.#live.values()) live.driver.wake();
    this.sweep();
  }

  #secrets(platform: GatewayPlatform): Record<string, string> {
    return this.#credentials.get(gatewayConnectionId(platform)) ?? {};
  }

  #configured(platform: GatewayPlatform, values: Record<string, string>): boolean {
    const needed = [
      ...GATEWAY_SECRET_FIELDS[platform],
      ...GATEWAY_PLAIN_FIELDS[platform].filter((key) => key !== "mailbox" && key !== "authServer"),
    ];
    return needed.every((key) => (values[key] ?? "").trim().length > 0);
  }

  #context(platform: GatewayPlatform, values: Record<string, string>): GatewayDriverContext {
    const secrets: Record<string, string> = {};
    const fields: Record<string, string> = {};
    for (const key of GATEWAY_SECRET_FIELDS[platform]) secrets[key] = values[key] ?? "";
    for (const key of GATEWAY_PLAIN_FIELDS[platform]) fields[key] = values[key] ?? "";
    for (const secret of Object.values(secrets)) if (secret) registerSecretValue(secret);
    return { secrets, fields, clock: this.#clock };
  }

  async #stopLive(platform: GatewayPlatform): Promise<void> {
    const live = this.#live.get(platform);
    if (!live) return;
    this.#live.delete(platform);
    live.ended.abort();
    await live.driver.stop();
  }

  #restart(platform: GatewayPlatform, options: { forgetCursor: boolean } = { forgetCursor: false }): void {
    const stopping = this.#stopLive(platform);
    const earlier = this.#restarts.get(platform) ?? Promise.resolve();
    const restart = Promise.allSettled([earlier, stopping])
      .then(() => this.#stopLive(platform))
      .then(() => {
        if (options.forgetCursor) this.#store.setCursor(platform, null, this.#now());
        if (!this.#stopped) this.#startLive(platform);
      })
      .catch((error: unknown) =>
        logger.warn("A messaging gateway did not restart.", {
          platform,
          cause: error instanceof Error ? error.message : String(error),
        }),
      )
      .finally(() => {
        if (this.#restarts.get(platform) === restart) this.#restarts.delete(platform);
      });
    this.#restarts.set(platform, restart);
  }

  #startLive(platform: GatewayPlatform): void {
    const record = this.#store.connection(platform);
    const values = this.#secrets(platform);
    if (!record.enabled || !this.#configured(platform, values)) {
      this.#changed();
      return;
    }
    const driver = this.#drivers(platform, this.#context(platform, values));
    if (!driver) return;
    const live: Live = { driver, state: "connecting", reason: null, ended: new AbortController() };
    this.#live.set(platform, live);
    for (const notify of [...this.#liveWaiters]) notify(platform);
    driver.start(
      {
        receive: (messages, cursor) => this.#receive(platform, messages, cursor, live.ended.signal),
        state: (state, reason) => {
          if (this.#live.get(platform) !== live) return;
          live.state = state;
          live.reason = reason;
          if (state === "connected") this.sweep();
          this.#changed();
        },
      },
      record.cursor,
    );
    this.#changed();
  }

  #view(platform: GatewayPlatform): GatewayView {
    const record = this.#store.connection(platform);
    const values = this.#secrets(platform);
    const live = this.#live.get(platform);
    const configured = this.#configured(platform, values);
    const fields: Record<string, string> = {};
    for (const key of GATEWAY_PLAIN_FIELDS[platform]) fields[key] = values[key] ?? "";
    const paused =
      record.agentId !== null &&
      this.#agents.agentExists(record.agentId) &&
      !this.#agents.agentLimitable(record.agentId);
    const state: GatewayState = !record.enabled
      ? "off"
      : !configured
        ? "not-set-up"
        : paused
          ? "paused"
          : (live?.state ?? "connecting");
    return {
      platform,
      enabled: record.enabled,
      savedSecrets: GATEWAY_SECRET_FIELDS[platform].filter((key) => (values[key] ?? "").length > 0),
      fields,
      state,
      reason:
        state === "paused"
          ? "provider"
          : state === "error" || state === "reconnecting" || state === "needs-access"
            ? (live?.reason ?? null)
            : null,
      accountName: record.accountName,
      agentId: record.agentId,
      allowed: this.#store.allowed(platform),
      blocked: this.#store.blocked(platform),
      sendsAnswers: OUTBOUND.has(platform),
    };
  }

  list(): GatewayView[] {
    return GATEWAY_PLATFORMS.map((platform) => this.#view(platform));
  }

  async save(input: SaveGatewayInput): Promise<GatewayView[]> {
    const { platform } = input;
    const now = this.#now();
    let restart = false;
    let forgetCursor = false;
    if (input.secrets || input.fields) {
      const current = this.#secrets(platform);
      const next = { ...current };
      for (const key of GATEWAY_SECRET_FIELDS[platform]) {
        const value = input.secrets?.[key]?.trim();
        if (value) next[key] = value.slice(0, GATEWAY_LIMITS.secret);
      }
      for (const key of GATEWAY_PLAIN_FIELDS[platform]) {
        const value = input.fields?.[key];
        if (value !== undefined) next[key] = cleanText(value, GATEWAY_LIMITS.field);
      }
      if (JSON.stringify(next) !== JSON.stringify(current)) {
        await this.#credentials.set(gatewayConnectionId(platform), next);
        this.#store.setAccountName(platform, null, now);
        restart = true;
        forgetCursor = true;
      }
    }
    if (input.agentId !== undefined) this.#store.setTarget(platform, input.agentId, null, now);
    if (input.enabled !== undefined && input.enabled !== this.#store.connection(platform).enabled) {
      this.#store.setEnabled(platform, input.enabled, now);
      restart = true;
    }
    if (restart) this.#restart(platform, { forgetCursor });
    this.#changed();
    return this.list();
  }

  async forget(platform: GatewayPlatform): Promise<GatewayView[]> {
    const now = this.#now();
    this.#store.setEnabled(platform, false, now);
    this.#store.setAccountName(platform, null, now);
    await this.#credentials.clear(gatewayConnectionId(platform));
    this.#restart(platform, { forgetCursor: true });
    this.#changed();
    return this.list();
  }

  async test(platform: GatewayPlatform): Promise<GatewayTestResult> {
    const values = this.#secrets(platform);
    if (!this.#configured(platform, values)) return { ok: false, reason: "token", accountName: null };
    const driver = this.#drivers(platform, this.#context(platform, values));
    if (!driver) return { ok: false, reason: "token", accountName: null };
    const result = await driver.test();
    if (!result.ok) return { ok: false, reason: result.reason, accountName: null };
    this.#store.setAccountName(platform, result.accountName, this.#now());
    this.#changed();
    return { ok: true, reason: null, accountName: result.accountName };
  }

  allow(input: GatewaySenderInput): GatewayView[] {
    const id = cleanText(input.id, GATEWAY_LIMITS.senderId);
    if (!id) throw new Error(sourceText("error.messaging.gateway.senderMissing"));
    if (this.#store.allowed(input.platform).length >= GATEWAY_LIMITS.senders)
      throw new Error(sourceText("error.messaging.gateway.sendersFull", { limit: GATEWAY_LIMITS.senders }));
    const sender: GatewayAllowedSender = {
      id: input.platform === "email" ? id.toLowerCase() : id,
      kind: input.kind,
      name: cleanText(input.name, GATEWAY_LIMITS.senderName) || id,
      mode: OUTBOUND.has(input.platform) ? input.mode : "read",
    };
    this.#store.allow(input.platform, sender, this.#now());
    this.#changed();
    return this.list();
  }

  removeSender(platform: GatewayPlatform, senderId: string): GatewayView[] {
    this.#store.removeSender(platform, senderId);
    this.#changed();
    return this.list();
  }

  places(): GatewayPlace[] {
    return GATEWAY_PLATFORMS.flatMap((platform) => {
      if (!OUTBOUND.has(platform)) return [];
      const record = this.#store.connection(platform);
      if (!record.enabled) return [];
      return this.#store
        .allowed(platform)
        .filter((sender) => sender.mode === "reply" && (sender.kind === "group" || platform !== "discord"))
        .map((sender) => ({
          connectionId: record.connectionId,
          placeId: sender.id,
          platform,
          connection: record.accountName ?? PLATFORM_NAMES[platform],
          name: sender.name,
        }));
    });
  }

  connectionOn(connectionId: string): boolean {
    const platform = gatewayPlatformOf(connectionId);
    return platform !== null && this.#switchedOn(platform);
  }

  #switchedOn(platform: GatewayPlatform): boolean {
    return this.#store.connection(platform).enabled && this.#configured(platform, this.#secrets(platform));
  }

  async #liveWithin(platform: GatewayPlatform, waitMs: number, stop: AbortSignal): Promise<Live | null> {
    const live = this.#live.get(platform);
    if (live || this.#stopped) return live ?? null;
    const waited = new AbortController();
    const notify = (started: GatewayPlatform) => {
      if (started === platform) waited.abort();
    };
    this.#liveWaiters.add(notify);
    try {
      await this.#clock.sleep(waitMs, AbortSignal.any([waited.signal, this.#ending.signal, stop]));
    } finally {
      this.#liveWaiters.delete(notify);
    }
    return this.#live.get(platform) ?? null;
  }

  async post(
    connectionId: string,
    placeId: string,
    text: string,
    stop: AbortSignal = new AbortController().signal,
  ): Promise<{ posted: true } | { failure: "gone" | "not-running" | "refused" | "unknown" }> {
    const platform = gatewayPlatformOf(connectionId);
    if (!platform || !OUTBOUND.has(platform) || !this.#switchedOn(platform)) return { failure: "gone" };
    const live = await this.#liveWithin(platform, POST_WAIT_MS, stop);
    if (!this.#store.allowed(platform).some((sender) => sender.id === placeId && sender.mode === "reply"))
      return { failure: "refused" };
    if (!live || stop.aborted) return { failure: "not-running" };
    for (const part of splitGatewayText(text, GATEWAY_TEXT_LIMITS[platform])) {
      const result = await live.driver.send({ chatId: placeId, threadKey: "", replyTo: null }, part);
      if (!result.sent)
        return { failure: result.reason === "network" || result.reason === "server" ? "unknown" : "refused" };
    }
    return { posted: true };
  }

  #senderEntry(platform: GatewayPlatform, senderId: string, chatId: string): GatewayAllowedSender | null {
    const allowed = this.#store.allowed(platform);
    const normalized = platform === "email" ? senderId.toLowerCase() : senderId;
    return (
      allowed.find((sender) => sender.kind === "contact" && sender.id === normalized) ??
      allowed.find((sender) => sender.kind === "group" && sender.id === chatId) ??
      null
    );
  }

  async #receive(
    platform: GatewayPlatform,
    messages: readonly InboundMessage[],
    cursor: string | null,
    ended: AbortSignal,
  ): Promise<void> {
    const connectionId = gatewayConnectionId(platform);
    let changed = false;
    for (const message of messages) {
      if (message.fromBot) continue;
      const existing = this.#store.inbox(connectionId, message.key);
      if (existing && existing.status !== "received") continue;
      const sender = this.#senderEntry(platform, message.senderId, message.chatId);
      const now = this.#now();
      if (!sender || message.unverified) {
        this.#store.block(
          platform,
          {
            senderId: message.senderId,
            chatId: message.chatId,
            name: message.senderName || message.senderId,
            reason: message.unverified ? "unverified" : null,
          },
          now,
        );
        changed = true;
        continue;
      }
      this.#store.receive(
        connectionId,
        { key: message.key, chatId: message.chatId, threadKey: encodePlace(message), senderId: message.senderId },
        now,
      );
      await this.#handOff(platform, message, sender, ended);
      changed = true;
    }
    if (cursor !== null) this.#store.setCursor(platform, cursor, this.#now());
    if (changed) this.#changed();
  }

  async #handOff(
    platform: GatewayPlatform,
    message: InboundMessage,
    sender: GatewayAllowedSender,
    ended: AbortSignal,
  ): Promise<void> {
    for (let tries = 1; ; tries += 1) {
      const handoff = await this.#enqueue(platform, message, sender);
      if (handoff === "done") return;
      if (handoff === "refused" || tries >= HANDOFF_TRIES) {
        const connectionId = gatewayConnectionId(platform);
        this.#store.update(connectionId, message.key, { status: "failed", error: "enqueue" }, this.#now());
        void this.#tellNotDelivered(platform, message, sender);
        return;
      }
      await this.#clock.sleep(backoffDelay(tries - 1, GATEWAY_BACKOFF, this.#clock.random()), ended);
      if (ended.aborted) throw new GatewayHttpError("network");
    }
  }

  async #tellNotDelivered(
    platform: GatewayPlatform,
    message: InboundMessage,
    sender: GatewayAllowedSender,
  ): Promise<void> {
    const live = this.#live.get(platform);
    if (!live || !OUTBOUND.has(platform) || sender.mode !== "reply") return;
    const place: GatewayReplyPlace = {
      chatId: message.chatId,
      threadKey: message.threadKey,
      replyTo: message.replyTo,
    };
    const result = await live.driver.send(place, sourceText("error.messaging.gateway.notDelivered"));
    if (!result.sent)
      logger.warn("The sender of a lost gateway message was not told.", { platform, reason: result.reason });
  }

  async #enqueue(platform: GatewayPlatform, message: InboundMessage, sender: GatewayAllowedSender): Promise<Handoff> {
    const connectionId = gatewayConnectionId(platform);
    const record = this.#store.connection(platform);
    const agentId = record.agentId;
    if (!agentId || !this.#agents.agentExists(agentId)) {
      this.#store.update(connectionId, message.key, { status: "failed", error: "target" }, this.#now());
      return "done";
    }
    if (!this.#agents.agentLimitable(agentId)) {
      this.#store.update(connectionId, message.key, { status: "failed", error: "provider" }, this.#now());
      this.#changed();
      return "done";
    }
    const name = message.senderName || sender.name;
    const chatTitle = message.isDirect ? name : message.chatName || name;
    try {
      const deliveryId = await this.#agents.enqueue({
        agentId,
        routineId: gatewayRoutineId(platform, message.chatId),
        sourceName: sourceText("status.messaging.gateway.source", { platform: PLATFORM_NAMES[platform], name }),
        chatTitle: sourceText("status.messaging.gateway.source", {
          platform: PLATFORM_NAMES[platform],
          name: chatTitle,
        }),
        text: message.text.trim() || sourceText("status.messaging.gateway.noText"),
        idempotencyKey: `gateway:${connectionId}:${message.key}`,
      });
      this.#store.update(connectionId, message.key, { status: "queued", deliveryId, error: null }, this.#now());
      return "done";
    } catch (error) {
      logger.warn("A gateway message did not reach the agent.", {
        platform,
        cause: error instanceof Error ? error.message : String(error),
      });
      return error instanceof RoutineInputError ? "refused" : "failed";
    }
  }

  sweep(): void {
    if (this.#stopped) return;
    if (this.#sweeping) {
      this.#sweepAgain = true;
      return;
    }
    this.#sweeping = this.#sweepOnce()
      .catch((error: unknown) =>
        logger.warn("The gateway sweep failed.", { cause: error instanceof Error ? error.message : String(error) }),
      )
      .finally(() => {
        this.#sweeping = null;
        if (this.#sweepAgain) {
          this.#sweepAgain = false;
          this.sweep();
        }
      });
  }

  sweeping(): Promise<void> {
    return this.#sweeping ?? Promise.resolve();
  }

  async #sweepOnce(): Promise<void> {
    let changed = false;
    for (const record of this.#store.open()) {
      if (this.#stopped) return;
      if (record.status === "queued") changed = this.#settleDelivery(record) || changed;
      const current = this.#store.inbox(record.connectionId, record.key);
      if (current && current.status === "answered") changed = (await this.#sendAnswer(current)) || changed;
    }
    if (changed) this.#changed();
  }

  #settleDelivery(record: InboxRecord): boolean {
    const now = this.#now();
    const delivery = record.deliveryId ? this.#agents.delivery(record.deliveryId) : null;
    if (!delivery) {
      this.#store.update(record.connectionId, record.key, { status: "failed", error: "gone" }, now);
      return true;
    }
    if (OPEN_DELIVERY.has(delivery.status)) return false;
    if (delivery.status !== "completed") {
      this.#store.update(record.connectionId, record.key, { status: "failed", error: delivery.status }, now);
      return true;
    }
    const platform = gatewayPlatformOf(record.connectionId);
    const sender = platform ? this.#senderEntry(platform, record.senderId, record.chatId) : null;
    if (!platform || !OUTBOUND.has(platform) || sender?.mode !== "reply") {
      this.#store.update(record.connectionId, record.key, { status: "skipped", error: null }, now);
      return true;
    }
    this.#store.update(record.connectionId, record.key, { status: "answered" }, now);
    return true;
  }

  #answerParts(record: InboxRecord, platform: GatewayPlatform): string[] | null {
    const delivery = record.deliveryId ? this.#agents.delivery(record.deliveryId) : null;
    if (!delivery?.turnId) return null;
    const answer = this.#agents.answer(delivery.agentId, delivery.turnId);
    return answer === null ? [] : splitGatewayText(answer, GATEWAY_TEXT_LIMITS[platform]);
  }

  async #sendAnswer(record: InboxRecord): Promise<boolean> {
    const platform = gatewayPlatformOf(record.connectionId);
    const retryKey = `${record.connectionId}:${record.key}`;
    const waitUntil = this.#retryAt.get(retryKey);
    if (waitUntil !== undefined && waitUntil > this.#clock.now()) return false;
    if (!platform) return false;
    const sender = this.#senderEntry(platform, record.senderId, record.chatId);
    const live = this.#live.get(platform);
    if (sender?.mode !== "reply" || !this.#store.connection(platform).enabled) {
      this.#store.update(record.connectionId, record.key, { status: "failed", error: "off" }, this.#now());
      return true;
    }
    if (!live) return false;
    const parts = this.#answerParts(record, platform);
    if (parts === null) {
      this.#store.update(record.connectionId, record.key, { status: "failed", error: "answer" }, this.#now());
      return true;
    }
    const place: GatewayReplyPlace = { chatId: record.chatId, ...decodePlace(record.threadKey) };
    for (let index = record.sentParts; index < parts.length; index += 1) {
      this.#store.update(record.connectionId, record.key, { status: "sending" }, this.#now());
      const result = await live.driver.send(index === 0 ? place : { ...place, replyTo: null }, parts[index] ?? "");
      if (!result.sent) {
        const retryable = result.reason === "rate" || result.reason === "network" || result.reason === "server";
        const attempts = (this.#retries.get(retryKey) ?? 0) + 1;
        if (retryable && attempts < 8) {
          this.#retries.set(retryKey, attempts);
          this.#retryAt.set(
            retryKey,
            this.#clock.now() + backoffDelay(attempts, GATEWAY_BACKOFF, this.#clock.random()),
          );
          this.#store.update(record.connectionId, record.key, { status: "answered", sentParts: index }, this.#now());
        } else {
          this.#store.update(
            record.connectionId,
            record.key,
            { status: "failed", sentParts: index, error: result.reason },
            this.#now(),
          );
          this.#retries.delete(retryKey);
          this.#retryAt.delete(retryKey);
        }
        return true;
      }
      this.#store.update(record.connectionId, record.key, { status: "answered", sentParts: index + 1 }, this.#now());
    }
    this.#retries.delete(retryKey);
    this.#retryAt.delete(retryKey);
    this.#store.update(record.connectionId, record.key, { status: "sent", error: null }, this.#now());
    return true;
  }
}
