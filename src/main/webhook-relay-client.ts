import type { WebhookRelayConnection, WebhookRelayStatus } from "@marion/contracts/ipc";
import {
  decodeBase64,
  decodeWebhookRelayServerMessage,
  WEBHOOK_RELAY_CLOSE,
  WEBHOOK_RELAY_PING,
  WEBHOOK_RELAY_PROTOCOL_VERSION,
  type WebhookDeliveryStatus,
  type WebhookRelayDelivery,
  webhookRelayRouteUrl,
  webhookRelaySocketUrl,
} from "@marion/contracts/webhook-relay-protocol";
import { createMarionLogger } from "@marion/logging";
import { Deferred, Effect, Schema } from "effect";
import WebSocket from "ws";
import type { WebhookRouteConflict } from "./host-events-api";
import type { HostWebhookRelay, WebhookIngressDelivery } from "./host-events-service";

const logger = createMarionLogger("webhook-relay");

const FIRST_RETRY_MS = 1_000;
const MAX_RETRY_MS = 60_000;
const PING_INTERVAL_MS = 30_000;
const PONG_TIMEOUT_MS = 10_000;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const READY_TIMEOUT_MS = 10_000;
const TEST_TIMEOUT_MS = 15_000;
const MAX_MESSAGE_BYTES = 512 * 1024;

export interface WebhookRelayConfig {
  url: string;
  token: string;
}

export class WebhookRelayNotSetUp extends Schema.TaggedError<WebhookRelayNotSetUp>()("WebhookRelayNotSetUp", {
  cause: Schema.Defect(),
}) {}

export interface WebhookRelayTiming {
  firstRetryMs: number;
  maxRetryMs: number;
  pingIntervalMs: number;
  pongTimeoutMs: number;
  readyTimeoutMs: number;
}

export interface WebhookRelayClientOptions {
  receive: (
    delivery: WebhookIngressDelivery,
  ) => Effect.Effect<{ status: WebhookDeliveryStatus }, { readonly cause: unknown }>;
  changed?: (status: WebhookRelayStatus) => void;
  timing?: Partial<WebhookRelayTiming>;
}

const SETTLED: ReadonlySet<WebhookRelayConnection> = new Set(["connected", "unauthorized", "offline", "not-set-up"]);

function closedConnection(code: number): WebhookRelayConnection {
  return code === WEBHOOK_RELAY_CLOSE.unauthorized || code === WEBHOOK_RELAY_CLOSE.unsupportedVersion
    ? "unauthorized"
    : "offline";
}

export class WebhookRelayClient implements HostWebhookRelay {
  readonly #options: WebhookRelayClientOptions;
  readonly #timing: WebhookRelayTiming;
  readonly #routes = new Set<string>();
  #config: WebhookRelayConfig | null = null;
  #socket: WebSocket | null = null;
  #connection: WebhookRelayConnection = "not-set-up";
  #ready = false;
  #retryDelayMs: number;
  #retryTimer: ReturnType<typeof setTimeout> | null = null;
  #pingTimer: ReturnType<typeof setInterval> | null = null;
  #pongTimer: ReturnType<typeof setTimeout> | null = null;
  #readyTimer: ReturnType<typeof setTimeout> | null = null;
  #routesQueued = false;
  #disposed = false;
  #waiters: Array<(status: WebhookRelayStatus) => void> = [];

  constructor(options: WebhookRelayClientOptions) {
    this.#options = options;
    this.#timing = {
      firstRetryMs: options.timing?.firstRetryMs ?? FIRST_RETRY_MS,
      maxRetryMs: options.timing?.maxRetryMs ?? MAX_RETRY_MS,
      pingIntervalMs: options.timing?.pingIntervalMs ?? PING_INTERVAL_MS,
      pongTimeoutMs: options.timing?.pongTimeoutMs ?? PONG_TIMEOUT_MS,
      readyTimeoutMs: options.timing?.readyTimeoutMs ?? READY_TIMEOUT_MS,
    };
    this.#retryDelayMs = this.#timing.firstRetryMs;
  }

  status(): WebhookRelayStatus {
    return {
      configured: this.#config !== null,
      connected: this.#connection === "connected",
      url: this.#config?.url ?? null,
      connection: this.#connection,
    };
  }

  configured(): boolean {
    return this.#config !== null;
  }

  configure(config: WebhookRelayConfig | null): void {
    if (this.#disposed) return;
    this.#config = config;
    this.#retryDelayMs = this.#timing.firstRetryMs;
    this.#drop();
    if (config) this.#connect();
    else this.#setConnection("not-set-up");
  }

  wake(): void {
    if (this.#disposed || !this.#config) return;
    this.#retryDelayMs = this.#timing.firstRetryMs;
    if (this.#ready) {
      this.#ping();
      return;
    }
    this.#drop();
    this.#connect();
  }

  readonly reconnect = Effect.fn("WebhookRelay.reconnect")(function* (this: WebhookRelayClient) {
    if (!this.#config) return this.status();
    const settled = yield* Deferred.make<WebhookRelayStatus>();
    yield* Effect.sync(() => {
      this.#waiters.push((status) => Deferred.doneUnsafe(settled, Effect.succeed(status)));
      this.#retryDelayMs = this.#timing.firstRetryMs;
      this.#drop();
      this.#connect();
    });
    return yield* Deferred.await(settled).pipe(
      Effect.timeoutOrElse({ duration: TEST_TIMEOUT_MS, orElse: () => Effect.sync(() => this.status()) }),
    );
  });

  dispose(): Effect.Effect<void> {
    return Effect.sync(() => {
      this.#disposed = true;
      this.#drop();
      this.#flushWaiters();
    });
  }

  connected(): boolean {
    return this.#connection === "connected";
  }

  setEnabled(_enabled: boolean): void {}

  setAccountActive(_active: boolean): void {}

  refresh(): void {
    this.#queueRoutes();
  }

  ensureHost(): Effect.Effect<void> {
    return Effect.void;
  }

  registerRoute(routeId: string): Effect.Effect<string, WebhookRelayNotSetUp | WebhookRouteConflict> {
    return Effect.suspend(() => {
      const config = this.#config;
      if (!config) return Effect.fail(new WebhookRelayNotSetUp({ cause: new Error("No webhook relay is set up.") }));
      if (!this.#routes.has(routeId)) {
        this.#routes.add(routeId);
        this.#queueRoutes();
      }
      return Effect.succeed(webhookRelayRouteUrl(config.url, routeId));
    });
  }

  revokeRoute(routeId: string): Effect.Effect<void> {
    return Effect.sync(() => {
      if (this.#routes.delete(routeId)) this.#queueRoutes();
    });
  }

  #connect(): void {
    const config = this.#config;
    if (!config || this.#disposed) return;
    this.#setConnection("connecting");
    let socket: WebSocket;
    try {
      socket = new WebSocket(webhookRelaySocketUrl(config.url), {
        handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
        maxPayload: MAX_MESSAGE_BYTES,
        followRedirects: false,
      });
    } catch {
      this.#closed("offline", false);
      return;
    }
    this.#socket = socket;
    socket.on("open", () => {
      if (socket !== this.#socket) return;
      socket.send(JSON.stringify({ type: "hello", version: WEBHOOK_RELAY_PROTOCOL_VERSION, token: config.token }));
      this.#waitForReady(socket);
    });
    socket.on("message", (data, isBinary) => {
      if (socket !== this.#socket || isBinary) return;
      this.#received(socket, data.toString());
    });
    socket.on("close", (code) => {
      if (socket !== this.#socket) return;
      this.#closed(closedConnection(code), code === WEBHOOK_RELAY_CLOSE.replaced);
    });
    socket.on("error", () => {
      if (socket !== this.#socket) return;
      this.#closed("offline", false);
    });
    socket.on("unexpected-response", (_request, response) => {
      if (socket !== this.#socket) return;
      this.#closed(response.statusCode === 401 || response.statusCode === 403 ? "unauthorized" : "offline", false);
    });
  }

  #received(socket: WebSocket, text: string): void {
    this.#clearPongTimer();
    const message = decodeWebhookRelayServerMessage(text);
    if (!message) return;
    if (message.type === "ready") {
      if (this.#ready) return;
      this.#ready = true;
      this.#clearReadyTimer();
      this.#retryDelayMs = this.#timing.firstRetryMs;
      this.#startPings();
      this.#sendRoutes();
      this.#setConnection("connected");
      logger.info("The webhook relay is connected.");
      return;
    }
    if (message.type === "webhook-delivery" && this.#ready) this.#deliver(socket, message);
  }

  #deliver(socket: WebSocket, delivery: WebhookRelayDelivery): void {
    let body: Uint8Array;
    try {
      body = decodeBase64(delivery.bodyBase64);
    } catch {
      this.#answer(socket, delivery.requestId, 400);
      return;
    }
    void Effect.runPromise(
      this.#options
        .receive({
          routeId: delivery.routeId,
          deliveryId: delivery.deliveryId,
          timestamp: delivery.timestamp,
          signature: delivery.signature,
          body,
          format: delivery.format,
          ...(delivery.event === undefined ? {} : { event: delivery.event }),
        })
        .pipe(
          Effect.map(({ status }) => status),
          Effect.catch(() => Effect.succeed<WebhookDeliveryStatus>(503)),
        ),
    ).then((status) => this.#answer(socket, delivery.requestId, status));
  }

  #answer(socket: WebSocket, requestId: string, status: WebhookDeliveryStatus): void {
    if (socket !== this.#socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: "webhook-delivery-result", requestId, status }));
  }

  #queueRoutes(): void {
    if (this.#routesQueued) return;
    this.#routesQueued = true;
    queueMicrotask(() => {
      this.#routesQueued = false;
      this.#sendRoutes();
    });
  }

  #sendRoutes(): void {
    const socket = this.#socket;
    if (!this.#ready || !socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: "routes", routeIds: [...this.#routes] }));
  }

  #startPings(): void {
    this.#stopPings();
    this.#pingTimer = setInterval(() => this.#ping(), this.#timing.pingIntervalMs);
    this.#pingTimer.unref?.();
  }

  #ping(): void {
    const socket = this.#socket;
    if (!socket || socket.readyState !== WebSocket.OPEN || this.#pongTimer) return;
    socket.send(WEBHOOK_RELAY_PING);
    this.#pongTimer = setTimeout(() => {
      this.#pongTimer = null;
      if (socket !== this.#socket) return;
      logger.warn("The webhook relay did not answer a ping. Reconnecting.");
      socket.terminate();
      this.#closed("offline", false);
    }, this.#timing.pongTimeoutMs);
    this.#pongTimer.unref?.();
  }

  #waitForReady(socket: WebSocket): void {
    this.#clearReadyTimer();
    this.#readyTimer = setTimeout(() => {
      this.#readyTimer = null;
      if (socket !== this.#socket) return;
      logger.warn("The webhook relay did not answer the sign-in. Reconnecting.");
      socket.terminate();
      this.#closed("offline", false);
    }, this.#timing.readyTimeoutMs);
    this.#readyTimer.unref?.();
  }

  #clearReadyTimer(): void {
    if (this.#readyTimer) clearTimeout(this.#readyTimer);
    this.#readyTimer = null;
  }

  #clearPongTimer(): void {
    if (this.#pongTimer) clearTimeout(this.#pongTimer);
    this.#pongTimer = null;
  }

  #stopPings(): void {
    if (this.#pingTimer) clearInterval(this.#pingTimer);
    this.#pingTimer = null;
    this.#clearPongTimer();
  }

  #closed(connection: WebhookRelayConnection, replaced: boolean): void {
    const wasReady = this.#ready;
    this.#drop();
    this.#setConnection(connection);
    if (wasReady) logger.info("The webhook relay connection closed.");
    if (replaced) logger.warn("Another Marion Agent connected to the webhook relay with the same token.");
    this.#scheduleRetry(replaced || connection === "unauthorized");
  }

  #scheduleRetry(slow: boolean): void {
    if (this.#disposed || !this.#config || this.#retryTimer) return;
    const base = slow ? this.#timing.maxRetryMs : this.#retryDelayMs;
    this.#retryDelayMs = Math.min(this.#retryDelayMs * 2, this.#timing.maxRetryMs);
    const delay = Math.round(base * (0.8 + Math.random() * 0.4));
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      this.#connect();
    }, delay);
    this.#retryTimer.unref?.();
  }

  #drop(): void {
    if (this.#retryTimer) clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    this.#clearReadyTimer();
    this.#stopPings();
    this.#ready = false;
    const socket = this.#socket;
    this.#socket = null;
    if (!socket) return;
    socket.removeAllListeners();
    socket.on("error", () => {});
    if (socket.readyState === WebSocket.OPEN) socket.close(1000, "closing");
    else socket.terminate();
  }

  #setConnection(connection: WebhookRelayConnection): void {
    const changed = connection !== this.#connection;
    this.#connection = connection;
    const status = this.status();
    if (SETTLED.has(connection)) this.#flushWaiters();
    if (changed) this.#options.changed?.(status);
  }

  #flushWaiters(): void {
    const waiters = this.#waiters;
    this.#waiters = [];
    const status = this.status();
    for (const waiter of waiters) waiter(status);
  }
}
