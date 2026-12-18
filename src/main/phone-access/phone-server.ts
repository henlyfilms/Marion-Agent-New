import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import { PHONE_BUILD_HEADER, PHONE_BUILD_META, PHONE_UNPAIR_PATH } from "@marion/contracts/ipc";
import {
  decodePhoneClientMessage,
  encodePhoneEvent,
  encodePhoneMessage,
  encodePhoneResult,
  PHONE_RESOURCE_PREFIX,
  PHONE_SOCKET_PATH,
  type PhoneResumeMessage,
  phoneResourceUrl,
} from "@marion/contracts/phone-wire";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { type WebSocket, WebSocketServer } from "ws";
import type { PhoneReply } from "../trusted-ipc";
import { forwardedHost } from "./phone-code-origins";
import { PHONE_BACKGROUND_COLOR, type PhoneImageRequest, phoneImageRequest, splashLinks } from "./phone-images";
import { PHONE_PAIRING_SCRIPT_HASH, phonePairingPage } from "./phone-pages";
import { PHONE_SERVICE_WORKER_PATH, phoneServiceWorkerSource } from "./service-worker-source";

const logger = createMarionLogger("phone-server");

export const PHONE_SESSION_COOKIE = "marion_phone";
const PHONE_BRIDGE_FILE = "phone-bridge.js";

const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const SOCKET_MAX_PAYLOAD = 512 * 1024 * 1024;
const PING_INTERVAL_MS = 30_000;
const PAIRING_FAILURE_LIMIT = 20;
const PAIRING_FAILURE_WINDOW_MS = 10 * 60_000;
const EVENT_HISTORY_LIMIT = 4_000;
const EVENT_HISTORY_BYTES = 24 * 1024 * 1024;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".txt": "text/plain; charset=utf-8",
};

const appContentSecurityPolicy = (frameOrigin: string | null) =>
  [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "media-src 'self' blob: data:",
    "connect-src 'self'",
    "worker-src 'self' blob:",
    frameOrigin === null ? "frame-src 'self' blob: data:" : `frame-src 'self' blob: data: ${frameOrigin}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");

const RESOURCE_CONTENT_SECURITY_POLICY = "sandbox allow-scripts allow-popups allow-forms allow-modals";

const FORWARDED_RESOURCE_HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "cache-control",
  "content-security-policy",
  "last-modified",
  "etag",
];

export interface PhoneResyncEvent {
  channel: string;
  args: readonly unknown[];
}

export type PhoneLocalChannel = (payload: unknown, phoneHost: string | null) => Promise<unknown>;

export interface PhoneServerOptions {
  rendererDirectory: string;
  sessionMatches: (cookieValue: string) => boolean;
  pair: (code: string) => string | null;
  invoke: (channel: string, payload: unknown, reply: PhoneReply) => void;
  fetchResource: (url: string, range: string | null) => Promise<Response>;
  clientsChanged: (count: number) => void;
  resync: (agentIds: readonly string[]) => Promise<readonly PhoneResyncEvent[]>;
  image: (request: PhoneImageRequest) => Promise<Buffer | null>;
  localChannel?: ((channel: string) => PhoneLocalChannel | null) | undefined;
  frameOrigin?: ((phoneHost: string | null) => Promise<string | null>) | undefined;
  clientEvents?: ((phoneHost: string | null) => Promise<readonly PhoneResyncEvent[]>) | undefined;
}

interface SentEvent {
  seq: number;
  message: string;
}

interface ClientState {
  host: string | null;
  acceptedAt: number;
  held: string[] | null;
  reports: number[];
}

const PAGE_REPORT_LIMIT = 30;
const PAGE_REPORT_WINDOW_MS = 60_000;

class PhoneRequestRejected extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "PhoneRequestRejected";
    this.status = status;
  }
}

export function phoneSessionCookie(request: IncomingMessage): string | null {
  return cookieValue(request, PHONE_SESSION_COOKIE);
}

function cookieValue(request: IncomingMessage, name: string): string | null {
  const header = request.headers.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return null;
}

function requestUrl(request: IncomingMessage): URL {
  return new URL(request.url ?? "/", "http://phone.invalid");
}

function sameOrigin(request: IncomingMessage): boolean {
  const origin = request.headers.origin;
  const host = request.headers["x-forwarded-host"] ?? request.headers.host;
  if (!origin || typeof host !== "string") return false;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function readBody(request: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new PhoneRequestRejected(413, "The request body is too large."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

function sessionCookie(value: string, secure: boolean): string {
  const attributes = [`${PHONE_SESSION_COOKIE}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  attributes.push(`Max-Age=${SESSION_MAX_AGE_SECONDS}`);
  if (secure) attributes.push("Secure");
  return attributes.join("; ");
}

function clearedSessionCookie(secure: boolean): string {
  const attributes = [`${PHONE_SESSION_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) attributes.push("Secure");
  return attributes.join("; ");
}

function isSecureRequest(request: IncomingMessage): boolean {
  return request.headers["x-forwarded-proto"] === "https" || request.headers["tailscale-user-login"] !== undefined;
}

function phoneBuildId(indexHtml: Buffer): string {
  return createHash("sha256").update(indexHtml).digest("base64url").slice(0, 16);
}

function injectPhoneShell(indexHtml: string, build: string): string {
  const head = [
    `<meta name="${PHONE_BUILD_META}" content="${build}" />`,
    '<meta name="apple-mobile-web-app-capable" content="yes" />',
    '<meta name="mobile-web-app-capable" content="yes" />',
    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />',
    '<meta name="apple-mobile-web-app-title" content="Marion Agent" />',
    `<meta name="theme-color" content="${PHONE_BACKGROUND_COLOR}" />`,
    '<link rel="manifest" href="/__marion/manifest.webmanifest" />',
    '<link rel="apple-touch-icon" sizes="180x180" href="/__marion/icon-180.png" />',
    ...splashLinks(),
    `<script type="module" src="/${PHONE_BRIDGE_FILE}"></script>`,
  ].join("\n    ");
  const withViewport = indexHtml.replace(
    /<meta name="viewport" content="[^"]*"\s*\/?>/u,
    '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover, interactive-widget=resizes-content" />',
  );
  return withViewport.replace(/<script\b/u, `${head}\n    <script`);
}

const MANIFEST = JSON.stringify({
  id: "/",
  name: "Marion Agent",
  short_name: "Marion",
  start_url: "/",
  scope: "/",
  display: "standalone",
  orientation: "any",
  background_color: PHONE_BACKGROUND_COLOR,
  theme_color: PHONE_BACKGROUND_COLOR,
  icons: [
    { src: "/__marion/icon-180.png", sizes: "180x180", type: "image/png", purpose: "any" },
    { src: "/__marion/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/__marion/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/__marion/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
    { src: "/__marion/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
});

function safePath(request: IncomingMessage): string {
  return requestUrl(request).pathname.slice(0, 120);
}

export class PhoneServer {
  readonly #options: PhoneServerOptions;
  readonly #sockets = new Map<WebSocket, ClientState>();
  readonly #alive = new WeakSet<WebSocket>();
  readonly #epoch = randomBytes(9).toString("base64url");
  #history: SentEvent[] = [];
  #historyBytes = 0;
  #seq = 0;
  #workerVersion: string | null = null;
  #server: Server | null = null;
  #socketServer: WebSocketServer | null = null;
  #ping: ReturnType<typeof setInterval> | null = null;
  #pairingFailures: number[] = [];
  #port: number | null = null;

  constructor(options: PhoneServerOptions) {
    this.#options = options;
  }

  get port(): number | null {
    return this.#port;
  }

  get clientCount(): number {
    return this.#sockets.size;
  }

  get epoch(): string {
    return this.#epoch;
  }

  get sequence(): number {
    return this.#seq;
  }

  async start(port: number): Promise<number> {
    if (this.#server && this.#port !== null) return this.#port;
    const socketServer = new WebSocketServer({ noServer: true, maxPayload: SOCKET_MAX_PAYLOAD });
    socketServer.on("error", (error) =>
      logger.warn("The phone connection server reported an error.", toLogValue(error)),
    );
    const server = createServer((request, response) => {
      void this.#route(request, response).catch((error: unknown) => this.#failed(request, response, error));
    });
    server.on("clientError", (error, socket) => {
      logger.warn("A phone sent a request that could not be read.", toLogValue(error));
      if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    });
    server.on("upgrade", (request, socket, head) => {
      const reason =
        requestUrl(request).pathname !== PHONE_SOCKET_PATH
          ? "path"
          : !this.#authorized(request)
            ? "session"
            : !sameOrigin(request)
              ? "origin"
              : null;
      if (reason !== null) {
        logger.warn("A phone connection was refused.", { reason, path: safePath(request) });
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      socketServer.handleUpgrade(request, socket, head, (client) =>
        this.#accept(client, forwardedHost(request.headers)),
      );
    });
    server.on("error", (error) => logger.error("The phone server reported an error.", toLogValue(error)));
    await new Promise<void>((resolveListen, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolveListen();
      });
    });
    const address = server.address();
    this.#port = isDynamicRecord(address) && typeof address.port === "number" ? address.port : port;
    this.#server = server;
    this.#socketServer = socketServer;
    this.#ping = setInterval(() => this.#checkAlive(), PING_INTERVAL_MS);
    this.#ping.unref();
    return this.#port;
  }

  async stop(): Promise<void> {
    if (this.#ping) clearInterval(this.#ping);
    this.#ping = null;
    for (const socket of this.#sockets.keys()) socket.terminate();
    this.#sockets.clear();
    this.#options.clientsChanged(0);
    this.#socketServer?.close();
    this.#socketServer = null;
    const server = this.#server;
    this.#server = null;
    this.#port = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }

  disconnectAll(): void {
    for (const socket of this.#sockets.keys()) socket.close(4001, "pairing-reset");
  }

  broadcast(channel: string, args: readonly unknown[]): void {
    this.#seq += 1;
    const message = encodePhoneEvent(this.#seq, channel, args);
    this.#remember({ seq: this.#seq, message });
    for (const [socket, state] of this.#sockets) {
      if (state.held) state.held.push(message);
      else this.#send(socket, message);
    }
  }

  sendEach(channel: string, args: (phoneHost: string | null) => readonly unknown[]): void {
    for (const [socket, state] of this.#sockets) {
      const message = encodePhoneEvent(0, channel, args(state.host));
      if (state.held) state.held.push(message);
      else this.#send(socket, message);
    }
  }

  #sendClientEvents(socket: WebSocket, state: ClientState): void {
    const events = this.#options.clientEvents;
    if (!events) return;
    void events(state.host).then(
      (list) => {
        for (const event of list) this.#send(socket, encodePhoneEvent(0, event.channel, event.args));
      },
      (error: unknown) => logger.warn("The phone could not get its own status.", toLogValue(error)),
    );
  }

  #remember(event: SentEvent): void {
    this.#history.push(event);
    this.#historyBytes += event.message.length;
    while (
      this.#history.length > EVENT_HISTORY_LIMIT ||
      (this.#historyBytes > EVENT_HISTORY_BYTES && this.#history.length > 1)
    ) {
      const dropped = this.#history.shift();
      if (dropped) this.#historyBytes -= dropped.message.length;
    }
  }

  #send(socket: WebSocket, message: string): void {
    if (socket.readyState !== socket.OPEN) return;
    socket.send(message, (error) => {
      if (!error) return;
      logger.warn("A phone message could not be sent. The connection was closed.", toLogValue(error));
      socket.terminate();
    });
  }

  #pageReport(socket: WebSocket, text: string): void {
    const state = this.#sockets.get(socket);
    if (!state) return;
    const now = Date.now();
    state.reports = state.reports.filter((time) => now - time < PAGE_REPORT_WINDOW_MS);
    if (state.reports.length >= PAGE_REPORT_LIMIT) return;
    state.reports.push(now);
    logger.warn("The phone page reported a problem.", { text });
  }

  #canReplay(resume: PhoneResumeMessage, acceptedAt: number): boolean {
    if (resume.epoch !== this.#epoch || resume.seq > acceptedAt) return false;
    if (resume.seq === acceptedAt) return true;
    const oldest = this.#history[0];
    return oldest !== undefined && oldest.seq <= resume.seq + 1;
  }

  #resume(socket: WebSocket, resume: PhoneResumeMessage): void {
    const state = this.#sockets.get(socket);
    if (!state) return;
    this.#sendClientEvents(socket, state);
    if (resume.epoch === null) {
      this.#send(socket, encodePhoneMessage({ t: "resumed", epoch: this.#epoch, seq: state.acceptedAt, full: false }));
      return;
    }
    if (this.#canReplay(resume, state.acceptedAt)) {
      const missed = this.#history.filter((event) => event.seq > resume.seq && event.seq <= state.acceptedAt);
      for (const event of missed) this.#send(socket, event.message);
      this.#send(socket, encodePhoneMessage({ t: "resumed", epoch: this.#epoch, seq: state.acceptedAt, full: false }));
      logger.info("A phone caught up after a reconnect.", { missed: missed.length });
      return;
    }
    state.held = [];
    this.#send(socket, encodePhoneMessage({ t: "resumed", epoch: this.#epoch, seq: state.acceptedAt, full: true }));
    logger.info("A phone needs a full refresh after a reconnect.", {
      sameServer: resume.epoch === this.#epoch,
      agents: resume.agents.length,
    });
    void this.#options
      .resync(resume.agents)
      .then(
        (events) => {
          for (const event of events) this.#send(socket, encodePhoneEvent(0, event.channel, event.args));
        },
        (error: unknown) => logger.error("The phone refresh could not be read.", toLogValue(error)),
      )
      .finally(() => {
        this.#send(socket, encodePhoneMessage({ t: "synced" }));
        const held = state.held ?? [];
        state.held = null;
        for (const message of held) this.#send(socket, message);
      });
  }

  #authorized(request: IncomingMessage): boolean {
    const value = cookieValue(request, PHONE_SESSION_COOKIE);
    return value !== null && this.#options.sessionMatches(value);
  }

  #accept(socket: WebSocket, host: string | null): void {
    this.#sockets.set(socket, { host, acceptedAt: this.#seq, held: null, reports: [] });
    this.#alive.add(socket);
    this.#options.clientsChanged(this.#sockets.size);
    socket.on("error", (error) => {
      logger.warn("A phone connection failed.", toLogValue(error));
      socket.terminate();
    });
    socket.on("pong", () => this.#alive.add(socket));
    socket.on("message", (data) => this.#receive(socket, data.toString()));
    socket.on("close", () => {
      this.#sockets.delete(socket);
      this.#options.clientsChanged(this.#sockets.size);
    });
  }

  #checkAlive(): void {
    for (const socket of this.#sockets.keys()) {
      if (!this.#alive.has(socket)) {
        socket.terminate();
        continue;
      }
      this.#alive.delete(socket);
      socket.ping();
    }
  }

  #receive(socket: WebSocket, text: string): void {
    const message = decodePhoneClientMessage(text);
    if (message === null) {
      logger.warn("A phone sent a message that could not be read. The connection was closed.");
      socket.close(1003, "invalid-message");
      return;
    }
    if (message.t === "resume") {
      this.#resume(socket, message);
      return;
    }
    if (message.t === "log") {
      this.#pageReport(socket, message.text);
      return;
    }
    const local = this.#options.localChannel?.(message.channel) ?? null;
    if (local !== null) {
      const host = this.#sockets.get(socket)?.host ?? null;
      void local(message.payload, host).then(
        (value) => this.#send(socket, encodePhoneResult(message.id, { value })),
        (error: unknown) => {
          logger.warn("A phone request failed.", { channel: message.channel, error: toLogValue(error) });
          this.#send(socket, encodePhoneResult(message.id, { error }));
        },
      );
      return;
    }
    this.#options.invoke(message.channel, message.payload, {
      done: (value) => this.#send(socket, encodePhoneResult(message.id, { value })),
      failed: (error) => {
        logger.warn("A phone request failed.", { channel: message.channel, error: toLogValue(error) });
        this.#send(socket, encodePhoneResult(message.id, { error }));
      },
    });
  }

  async #route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = requestUrl(request);
    if (url.pathname === "/pair") return this.#pairRoute(request, response, url);
    if (url.pathname === PHONE_UNPAIR_PATH) return this.#unpairRoute(request, response);
    if (url.pathname === "/__marion/manifest.webmanifest") {
      response.writeHead(200, { "Content-Type": CONTENT_TYPES[".webmanifest"], "Cache-Control": "no-cache" });
      response.end(MANIFEST);
      return;
    }
    if (url.pathname === PHONE_SERVICE_WORKER_PATH) return this.#workerRoute(response);
    const image = phoneImageRequest(url.pathname);
    if (image) return this.#imageRoute(response, image);
    if (!this.#authorized(request)) {
      if (url.pathname !== "/" && url.pathname !== "/index.html")
        logger.info("A phone without pairing asked for a page.", { path: safePath(request) });
      this.#page(response, 401, phonePairingPage("unpaired"));
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      logger.warn("A phone used a method that is not allowed.", {
        method: request.method ?? "",
        path: safePath(request),
      });
      response.writeHead(405).end();
      return;
    }
    if (url.pathname.startsWith(PHONE_RESOURCE_PREFIX)) return this.#resourceRoute(request, response, url);
    return this.#staticRoute(
      response,
      url.pathname,
      (await this.#options.frameOrigin?.(forwardedHost(request.headers))) ?? null,
    );
  }

  #unpairRoute(request: IncomingMessage, response: ServerResponse): void {
    if (request.method !== "POST" || !sameOrigin(request)) {
      logger.warn("A phone sent an unpair request that is not allowed.", { method: request.method ?? "" });
      response.writeHead(403).end();
      return;
    }
    logger.info("A phone removed its pairing.");
    response.writeHead(204, {
      "Set-Cookie": clearedSessionCookie(isSecureRequest(request)),
      "Cache-Control": "no-store",
    });
    response.end();
  }

  async #pairRoute(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    let code = url.searchParams.get("code");
    if (request.method === "POST") {
      const body = new URLSearchParams(await readBody(request, 8 * 1024));
      code = body.get("code");
    }
    if (code === null) {
      this.#page(response, 200, phonePairingPage("unpaired"));
      return;
    }
    const now = Date.now();
    this.#pairingFailures = this.#pairingFailures.filter((time) => now - time < PAIRING_FAILURE_WINDOW_MS);
    if (this.#pairingFailures.length >= PAIRING_FAILURE_LIMIT) {
      logger.warn("Phone pairing is locked after too many wrong codes.");
      this.#page(response, 429, phonePairingPage("locked"));
      return;
    }
    const session = this.#options.pair(extractPairingCode(code));
    if (session === null) {
      this.#pairingFailures.push(now);
      logger.warn("A phone sent a wrong pairing code.", { failures: this.#pairingFailures.length });
      this.#page(response, 403, phonePairingPage("refused"));
      return;
    }
    logger.info("A phone was paired.");
    response.writeHead(303, {
      Location: "/",
      "Set-Cookie": sessionCookie(session, isSecureRequest(request)),
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    response.end();
  }

  #page(response: ServerResponse, status: number, html: string): void {
    response.writeHead(status, {
      "Content-Type": CONTENT_TYPES[".html"],
      "Cache-Control": "no-store",
      "Content-Security-Policy": `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; manifest-src 'self'; script-src '${PHONE_PAIRING_SCRIPT_HASH}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(html);
  }

  async #imageRoute(response: ServerResponse, request: PhoneImageRequest): Promise<void> {
    const bytes = await this.#options.image(request);
    if (!bytes) {
      logger.warn("A phone app image is missing.", { kind: request.kind });
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "max-age=86400" });
    response.end(bytes);
  }

  async #workerRoute(response: ServerResponse): Promise<void> {
    if (this.#workerVersion === null) {
      const index = await readFile(resolve(this.#options.rendererDirectory, "index.html"));
      this.#workerVersion = phoneBuildId(index);
    }
    response.writeHead(200, {
      "Content-Type": CONTENT_TYPES[".js"],
      "Cache-Control": "no-cache",
      "Service-Worker-Allowed": "/",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(phoneServiceWorkerSource(this.#workerVersion, sourceText("error.connector.phonePageTitle")));
  }

  #failed(request: IncomingMessage, response: ServerResponse, error: unknown): void {
    const status = error instanceof PhoneRequestRejected ? error.status : 500;
    const details = { method: request.method ?? "", path: safePath(request), status, error: toLogValue(error) };
    if (status >= 500) logger.error("A phone request failed.", details);
    else logger.warn("A phone request was refused.", details);
    if (response.headersSent) {
      response.destroy();
      return;
    }
    response.writeHead(status, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(sourceText("error.connector.phoneRequestFailed"));
  }

  async #resourceRoute(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const target = phoneResourceUrl(`${url.pathname}${url.search}`);
    if (target === null) {
      response.writeHead(404).end();
      return;
    }
    const range = typeof request.headers.range === "string" ? request.headers.range : null;
    let upstream: Response;
    try {
      upstream = await this.#options.fetchResource(target, range);
    } catch (error) {
      throw new PhoneRequestRejected(
        502,
        `The file could not be read: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (upstream.status >= 400)
      logger.warn("A phone file request failed.", { status: upstream.status, scheme: target.split(":")[0] ?? "" });
    const headers: Record<string, string> = {
      "Content-Security-Policy": RESOURCE_CONTENT_SECURITY_POLICY,
      "X-Content-Type-Options": "nosniff",
      "Cross-Origin-Resource-Policy": "same-origin",
    };
    for (const name of FORWARDED_RESOURCE_HEADERS) {
      const value = upstream.headers.get(name);
      if (value === null) continue;
      headers[name] = name === "content-security-policy" ? `${value}; ${RESOURCE_CONTENT_SECURITY_POLICY}` : value;
    }
    response.writeHead(upstream.status, headers);
    if (request.method === "HEAD" || !upstream.body) {
      response.end();
      return;
    }
    const reader = upstream.body.getReader();
    response.on(
      "close",
      () =>
        void reader
          .cancel()
          .catch((error: unknown) => logger.debug("A phone file stream did not close cleanly.", toLogValue(error))),
    );
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!response.write(value)) await new Promise((resolveDrain) => response.once("drain", resolveDrain));
    }
    response.end();
  }

  async #staticRoute(response: ServerResponse, pathname: string, frameOrigin: string | null): Promise<void> {
    const root = resolve(this.#options.rendererDirectory);
    let relative = "index.html";
    if (pathname !== "/") {
      try {
        relative = decodeURIComponent(pathname).replace(/^\/+/u, "");
      } catch (error) {
        throw new PhoneRequestRejected(400, `The path could not be read: ${String(error)}`);
      }
    }
    const file = resolve(root, relative);
    if (file !== root && !file.startsWith(`${root}${sep}`)) {
      response.writeHead(404).end();
      return;
    }
    const isIndex = relative === "index.html";
    let bytes: Buffer;
    try {
      bytes = await readFile(file);
    } catch (error) {
      if (extname(relative) !== "") {
        logger.info("A phone asked for a file that does not exist.", {
          path: pathname.slice(0, 120),
          error: toLogValue(error),
        });
        response.writeHead(404).end();
        return;
      }
      return this.#staticRoute(response, "/", frameOrigin);
    }
    const headers: Record<string, string> = {
      "Content-Type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": isIndex || relative === PHONE_BRIDGE_FILE ? "no-cache" : "max-age=31536000, immutable",
    };
    if (extname(file) === ".html") {
      headers["Content-Security-Policy"] = appContentSecurityPolicy(frameOrigin);
      headers["Referrer-Policy"] = "no-referrer";
    }
    const build = isIndex ? phoneBuildId(bytes) : null;
    if (build !== null) headers[PHONE_BUILD_HEADER] = build;
    response.writeHead(200, headers);
    response.end(build !== null ? injectPhoneShell(bytes.toString("utf8"), build) : bytes);
  }
}

function extractPairingCode(input: string): string {
  const trimmed = input.trim();
  try {
    const url = new URL(trimmed);
    const code = url.searchParams.get("code") ?? new URLSearchParams(url.hash.slice(1)).get("code");
    if (code) return code;
  } catch {
    return trimmed;
  }
  return trimmed;
}
