import {
  decodeWebhookRelayHostMessage,
  encodeBase64,
  GITHUB_EVENT_PATTERN,
  GITHUB_WEBHOOK_FORMAT,
  GITHUB_WEBHOOK_HEADERS,
  MARION_WEBHOOK_FORMAT,
  MARION_WEBHOOK_HEADERS,
  STANDARD_WEBHOOK_HEADER_SETS,
  STANDARD_WEBHOOKS_FORMAT,
  WEBHOOK_DELIVERY_BODY_BYTES_LIMIT,
  WEBHOOK_DELIVERY_ID_PATTERN,
  WEBHOOK_RELAY_ANSWER_TIMEOUT_MS,
  WEBHOOK_RELAY_CLOSE,
  WEBHOOK_RELAY_HELLO_TIMEOUT_MS,
  WEBHOOK_RELAY_PONG,
  WEBHOOK_RELAY_PROTOCOL_VERSION,
  WEBHOOK_RELAY_WEBHOOKS_PATH,
  WEBHOOK_ROUTE_ID_PATTERN,
  WEBHOOK_TIMESTAMP_PATTERN,
  type WebhookDeliveryStatus,
  type WebhookRelayDelivery,
  type WebhookRelayFormat,
  webhookSignaturePattern,
} from "../../packages/contracts/src/webhook-relay-protocol";

export interface RelaySocket {
  send(text: string): void;
  close(code: number, reason: string): void;
  remember?(state: RelayHostState): void;
}

export interface RelayHostState {
  authenticated: boolean;
  routeIds: string[];
}

export interface RelayRateLimit {
  requests: number;
  windowMs: number;
}

export interface WebhookRelayOptions {
  token: string;
  now?: () => number;
  answerTimeoutMs?: number;
  helloTimeoutMs?: number;
  rateLimit?: RelayRateLimit;
  requestId?: () => string;
  onHostChange?: (state: RelayHostState) => void;
}

interface PendingDelivery {
  socket: RelaySocket;
  finish: (status: WebhookDeliveryStatus | 503) => void;
}

interface RateWindow {
  count: number;
  resetAt: number;
}

type SignedHeaders = Pick<WebhookRelayDelivery, "deliveryId" | "timestamp" | "signature" | "format" | "event">;

const DEFAULT_RATE_LIMIT: RelayRateLimit = { requests: 120, windowMs: 60_000 };
const RATE_TABLE_LIMIT = 10_000;
const AUTH_FAILURE_LIMIT = { requests: 5, windowMs: 60_000 };
const HELLO_LIMIT = 32;
const DELIVERY_LIMIT = 128;

interface PendingHello {
  timer: ReturnType<typeof setTimeout>;
  address: string;
  checking: boolean;
}

class AddressRates {
  readonly #entries = new Map<string, RateWindow>();

  blocked(address: string, limit: RelayRateLimit, now: number): boolean {
    const window = this.#entries.get(address);
    return window !== undefined && window.resetAt > now && window.count >= limit.requests;
  }

  record(address: string, limit: RelayRateLimit, now: number): boolean {
    const previous = this.#entries.get(address);
    this.#entries.delete(address);
    if (this.#entries.size >= RATE_TABLE_LIMIT) {
      const oldest = this.#entries.keys().next();
      if (!oldest.done) this.#entries.delete(oldest.value);
    }
    const window = previous && previous.resetAt > now ? previous : { count: 0, resetAt: now + limit.windowMs };
    window.count += 1;
    this.#entries.set(address, window);
    return window.count <= limit.requests;
  }
}
const ROUTE_PREFIX = `${WEBHOOK_RELAY_WEBHOOKS_PATH}/`;
const encoder = new TextEncoder();

export function isRelayHostState(value: unknown): value is RelayHostState {
  if (typeof value !== "object" || value === null || !("authenticated" in value) || !("routeIds" in value))
    return false;
  return (
    typeof value.authenticated === "boolean" &&
    Array.isArray(value.routeIds) &&
    value.routeIds.every((routeId) => typeof routeId === "string" && WEBHOOK_ROUTE_ID_PATTERN.test(routeId))
  );
}

async function sameSecret(left: string, right: string): Promise<boolean> {
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(left)),
    crypto.subtle.digest("SHA-256", encoder.encode(right)),
  ]);
  const first = new Uint8Array(a);
  const second = new Uint8Array(b);
  let difference = first.length ^ second.length;
  for (let index = 0; index < first.length; index += 1) difference |= (first[index] ?? 0) ^ (second[index] ?? 0);
  return difference === 0;
}

function answer(status: number, headers?: Record<string, string>): Response {
  return new Response(null, { status, ...(headers ? { headers } : {}) });
}

function isJsonContentType(value: string | null): boolean {
  return (value ?? "").split(";")[0]?.trim().toLowerCase() === "application/json";
}

async function readLimitedBody(request: Request): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > WEBHOOK_DELIVERY_BODY_BYTES_LIMIT) return null;
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > WEBHOOK_DELIVERY_BODY_BYTES_LIMIT) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function signedFields(
  format: WebhookRelayFormat,
  deliveryId: string | null,
  timestamp: string | null,
  signature: string | null,
): SignedHeaders | null {
  if (deliveryId === null || timestamp === null || signature === null) return null;
  if (!WEBHOOK_DELIVERY_ID_PATTERN.test(deliveryId) || !WEBHOOK_TIMESTAMP_PATTERN.test(timestamp)) return null;
  if (!webhookSignaturePattern(format).test(signature)) return null;
  return { deliveryId, timestamp, signature, format };
}

type HeaderCheck = { ok: true; fields: SignedHeaders } | { ok: false; status: 400 | 401 };

function readSignedHeaders(headers: Headers, receivedAtSeconds: number): HeaderCheck {
  const refused = (status: 400 | 401): HeaderCheck => ({ ok: false, status });
  if (headers.has(MARION_WEBHOOK_HEADERS.signature)) {
    const fields = signedFields(
      MARION_WEBHOOK_FORMAT,
      headers.get(MARION_WEBHOOK_HEADERS.deliveryId),
      headers.get(MARION_WEBHOOK_HEADERS.timestamp),
      headers.get(MARION_WEBHOOK_HEADERS.signature),
    );
    return fields ? { ok: true, fields } : refused(401);
  }
  if (headers.has(GITHUB_WEBHOOK_HEADERS.signature) || headers.has(GITHUB_WEBHOOK_HEADERS.event)) {
    const event = headers.get(GITHUB_WEBHOOK_HEADERS.event);
    if (event === null || !GITHUB_EVENT_PATTERN.test(event)) return refused(400);
    const fields = signedFields(
      GITHUB_WEBHOOK_FORMAT,
      headers.get(GITHUB_WEBHOOK_HEADERS.deliveryId),
      String(receivedAtSeconds),
      headers.get(GITHUB_WEBHOOK_HEADERS.signature),
    );
    return fields ? { ok: true, fields: { ...fields, event } } : refused(401);
  }
  for (const set of STANDARD_WEBHOOK_HEADER_SETS) {
    if (!headers.has(set.signature)) continue;
    const fields = signedFields(
      STANDARD_WEBHOOKS_FORMAT,
      headers.get(set.deliveryId),
      headers.get(set.timestamp),
      headers.get(set.signature),
    );
    return fields ? { ok: true, fields } : refused(401);
  }
  return refused(401);
}

export class WebhookRelayCore {
  readonly #token: string;
  readonly #now: () => number;
  readonly #answerTimeoutMs: number;
  readonly #helloTimeoutMs: number;
  readonly #rateLimit: RelayRateLimit;
  readonly #requestId: () => string;
  readonly #onHostChange: ((state: RelayHostState) => void) | undefined;
  readonly #hellos = new Map<RelaySocket, PendingHello>();
  readonly #authFailures = new AddressRates();
  readonly #pending = new Map<string, PendingDelivery>();
  readonly #rates = new AddressRates();
  #receiving = 0;
  #host: RelaySocket | null = null;
  #routes = new Set<string>();

  constructor(options: WebhookRelayOptions) {
    this.#token = options.token;
    this.#now = options.now ?? Date.now;
    this.#answerTimeoutMs = options.answerTimeoutMs ?? WEBHOOK_RELAY_ANSWER_TIMEOUT_MS;
    this.#helloTimeoutMs = options.helloTimeoutMs ?? WEBHOOK_RELAY_HELLO_TIMEOUT_MS;
    this.#rateLimit = options.rateLimit ?? DEFAULT_RATE_LIMIT;
    this.#requestId = options.requestId ?? (() => crypto.randomUUID());
    this.#onHostChange = options.onHostChange;
  }

  hostConnected(): boolean {
    return this.#host !== null;
  }

  hostAdmission(address: string): Response | null {
    if (this.#authFailures.blocked(address, AUTH_FAILURE_LIMIT, this.#now()))
      return answer(429, { "retry-after": "60" });
    if (this.#hellos.size >= HELLO_LIMIT) return answer(503, { "retry-after": "10" });
    return null;
  }

  hostOpened(socket: RelaySocket, address = "unknown"): void {
    if (this.hostAdmission(address)) {
      socket.close(4013, "try again later");
      return;
    }
    const timer = setTimeout(() => {
      this.#refuse(socket, WEBHOOK_RELAY_CLOSE.helloTimeout, "hello timeout");
    }, this.#helloTimeoutMs);
    this.#hellos.set(socket, { timer, address, checking: false });
  }

  restoreHost(socket: RelaySocket, state: RelayHostState): void {
    if (!state.authenticated) return;
    this.#host = socket;
    this.#routes = new Set(state.routeIds);
  }

  async hostMessage(socket: RelaySocket, text: string): Promise<void> {
    const waiting = this.#hellos.get(socket);
    if (socket !== this.#host && !waiting) return;
    if (waiting?.checking) return this.#refuse(socket, WEBHOOK_RELAY_CLOSE.invalidMessage, "already authenticating");
    const message = decodeWebhookRelayHostMessage(text);
    if (waiting) {
      if (this.#authFailures.blocked(waiting.address, AUTH_FAILURE_LIMIT, this.#now()))
        return this.#refuse(socket, WEBHOOK_RELAY_CLOSE.unauthorized, "try again later");
      if (message?.type !== "hello") return this.#refuse(socket, WEBHOOK_RELAY_CLOSE.invalidMessage, "hello expected");
      if (message.version !== WEBHOOK_RELAY_PROTOCOL_VERSION)
        return this.#refuse(socket, WEBHOOK_RELAY_CLOSE.unsupportedVersion, "unsupported version");
      waiting.checking = true;
      const authorized = await sameSecret(message.token, this.#token);
      if (this.#hellos.get(socket) !== waiting) return;
      if (!authorized) return this.#refuse(socket, WEBHOOK_RELAY_CLOSE.unauthorized, "unauthorized");
      this.#accept(socket);
      return;
    }
    switch (message?.type) {
      case "routes":
        this.#routes = new Set(message.routeIds);
        this.#hostChanged(socket);
        return;
      case "webhook-delivery-result": {
        const pending = this.#pending.get(message.requestId);
        if (pending?.socket === socket) pending.finish(message.status);
        return;
      }
      case "ping":
        socket.send(WEBHOOK_RELAY_PONG);
        return;
      default:
        socket.close(WEBHOOK_RELAY_CLOSE.invalidMessage, "invalid message");
        this.hostClosed(socket);
    }
  }

  hostClosed(socket: RelaySocket): void {
    this.#clearHello(socket);
    if (socket !== this.#host) return;
    this.#host = null;
    this.#routes = new Set();
    for (const pending of [...this.#pending.values()]) if (pending.socket === socket) pending.finish(503);
    this.#onHostChange?.({ authenticated: false, routeIds: [] });
  }

  async handleRequest(request: Request, clientAddress: string): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith(ROUTE_PREFIX)) return answer(pathname === "/" ? 200 : 404);
    const routeId = pathname.slice(ROUTE_PREFIX.length);
    if (!WEBHOOK_ROUTE_ID_PATTERN.test(routeId)) return answer(404);
    if (request.method !== "POST") return answer(405, { allow: "POST" });
    if (!this.#rates.record(clientAddress, this.#rateLimit, this.#now())) return answer(429, { "retry-after": "60" });
    if (!isJsonContentType(request.headers.get("content-type"))) return answer(415);
    if (this.#pending.size + this.#receiving >= DELIVERY_LIMIT) return answer(503, { "retry-after": "3" });
    this.#receiving += 1;
    let body: Uint8Array | null;
    try {
      body = await readLimitedBody(request);
    } finally {
      this.#receiving -= 1;
    }
    if (body === null) return answer(413);
    const headers = readSignedHeaders(request.headers, Math.floor(this.#now() / 1000));
    if (!headers.ok) return answer(headers.status);
    const host = this.#host;
    if (!host) return answer(503, { "retry-after": "60" });
    if (!this.#routes.has(routeId)) return answer(404);
    const status = await this.#forward(host, { routeId, ...headers.fields }, body);
    return answer(status, status === 503 ? { "retry-after": "60" } : undefined);
  }

  #clearHello(socket: RelaySocket): void {
    const waiting = this.#hellos.get(socket);
    if (waiting) clearTimeout(waiting.timer);
    this.#hellos.delete(socket);
  }

  #refuse(socket: RelaySocket, code: number, reason: string): void {
    const waiting = this.#hellos.get(socket);
    if (waiting) this.#authFailures.record(waiting.address, AUTH_FAILURE_LIMIT, this.#now());
    socket.close(code, reason);
    this.hostClosed(socket);
  }

  #accept(socket: RelaySocket): void {
    this.#clearHello(socket);
    const previous = this.#host;
    if (previous && previous !== socket) {
      this.hostClosed(previous);
      previous.close(WEBHOOK_RELAY_CLOSE.replaced, "replaced");
    }
    this.#host = socket;
    this.#routes = new Set();
    this.#hostChanged(socket);
    socket.send(JSON.stringify({ type: "ready" }));
  }

  #hostChanged(socket: RelaySocket): void {
    const state = { authenticated: true, routeIds: [...this.#routes] };
    socket.remember?.(state);
    this.#onHostChange?.(state);
  }

  #forward(
    host: RelaySocket,
    fields: SignedHeaders & { routeId: string },
    body: Uint8Array,
  ): Promise<WebhookDeliveryStatus | 503> {
    const requestId = this.#requestId();
    if (this.#pending.has(requestId)) return Promise.resolve(503);
    const delivery: WebhookRelayDelivery = {
      type: "webhook-delivery",
      requestId,
      routeId: fields.routeId,
      timestamp: fields.timestamp,
      deliveryId: fields.deliveryId,
      signature: fields.signature,
      bodyBase64: encodeBase64(body),
      format: fields.format,
      ...(fields.event === undefined ? {} : { event: fields.event }),
    };
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(503), this.#answerTimeoutMs);
      const finish = (status: WebhookDeliveryStatus | 503) => {
        if (!this.#pending.has(requestId)) return;
        clearTimeout(timer);
        this.#pending.delete(requestId);
        resolve(status);
      };
      this.#pending.set(requestId, { socket: host, finish });
      try {
        host.send(JSON.stringify(delivery));
      } catch {
        finish(503);
      }
    });
  }
}
