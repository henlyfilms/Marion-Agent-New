import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, resolve, sep } from "node:path";
import {
  decodePhoneCall,
  encodePhoneEvent,
  encodePhoneResult,
  PHONE_RESOURCE_PREFIX,
  PHONE_SOCKET_PATH,
  phoneResourceUrl,
} from "@marion/contracts/phone-wire";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { type WebSocket, WebSocketServer } from "ws";
import type { PhoneReply } from "../trusted-ipc";
import { phonePairingPage } from "./phone-pages";

const logger = createMarionLogger("phone-server");

export const PHONE_SESSION_COOKIE = "marion_phone";
const PHONE_BRIDGE_FILE = "phone-bridge.js";

const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const SOCKET_MAX_PAYLOAD = 512 * 1024 * 1024;
const PING_INTERVAL_MS = 30_000;
const PAIRING_FAILURE_LIMIT = 20;
const PAIRING_FAILURE_WINDOW_MS = 10 * 60_000;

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

const APP_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "media-src 'self' blob: data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src 'self' blob: data:",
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

export interface PhoneServerOptions {
  rendererDirectory: string;
  sessionMatches: (cookieValue: string) => boolean;
  pair: (code: string) => string | null;
  invoke: (channel: string, payload: unknown, reply: PhoneReply) => void;
  fetchResource: (url: string, range: string | null) => Promise<Response>;
  clientsChanged: (count: number) => void;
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
        reject(new Error("The request body is too large."));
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

function isSecureRequest(request: IncomingMessage): boolean {
  return request.headers["x-forwarded-proto"] === "https" || request.headers["tailscale-user-login"] !== undefined;
}

function injectPhoneShell(indexHtml: string): string {
  const head = [
    '<meta name="apple-mobile-web-app-capable" content="yes" />',
    '<meta name="mobile-web-app-capable" content="yes" />',
    '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />',
    '<meta name="apple-mobile-web-app-title" content="Marion Agent" />',
    '<link rel="manifest" href="/__marion/manifest.webmanifest" />',
    '<link rel="apple-touch-icon" href="/__marion/icon.png" />',
    `<script type="module" src="/${PHONE_BRIDGE_FILE}"></script>`,
  ].join("\n    ");
  const withViewport = indexHtml.replace(
    /<meta name="viewport" content="[^"]*"\s*\/?>/u,
    '<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />',
  );
  return withViewport.replace(/<script\b/u, `${head}\n    <script`);
}

const MANIFEST = JSON.stringify({
  name: "Marion Agent",
  short_name: "Marion",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: "#111111",
  theme_color: "#111111",
  icons: [{ src: "/__marion/icon.png", sizes: "512x512", type: "image/png" }],
});

export class PhoneServer {
  readonly #options: PhoneServerOptions;
  readonly #sockets = new Set<WebSocket>();
  readonly #alive = new WeakSet<WebSocket>();
  #server: Server | null = null;
  #socketServer: WebSocketServer | null = null;
  #ping: ReturnType<typeof setInterval> | null = null;
  #pairingFailures: number[] = [];
  #port: number | null = null;
  #iconFile: string | null = null;

  constructor(options: PhoneServerOptions) {
    this.#options = options;
  }

  get port(): number | null {
    return this.#port;
  }

  get clientCount(): number {
    return this.#sockets.size;
  }

  setIconFile(path: string | null): void {
    this.#iconFile = path;
  }

  async start(port: number): Promise<number> {
    if (this.#server && this.#port !== null) return this.#port;
    const socketServer = new WebSocketServer({ noServer: true, maxPayload: SOCKET_MAX_PAYLOAD });
    socketServer.on("error", (error) =>
      logger.warn("The phone connection server reported an error.", toLogValue(error)),
    );
    const server = createServer((request, response) => {
      void this.#route(request, response).catch(() => {
        if (!response.headersSent) response.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        response.end();
      });
    });
    server.on("upgrade", (request, socket, head) => {
      if (requestUrl(request).pathname !== PHONE_SOCKET_PATH || !this.#authorized(request) || !sameOrigin(request)) {
        socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      socketServer.handleUpgrade(request, socket, head, (client) => this.#accept(client));
    });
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
    for (const socket of this.#sockets) socket.terminate();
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
    for (const socket of this.#sockets) socket.close(4001, "pairing-reset");
  }

  broadcast(channel: string, args: readonly unknown[]): void {
    if (this.#sockets.size === 0) return;
    const message = encodePhoneEvent(channel, args);
    for (const socket of this.#sockets) {
      if (socket.readyState === socket.OPEN) {
        socket.send(message, (error) => {
          if (error) socket.terminate();
        });
      }
    }
  }

  #authorized(request: IncomingMessage): boolean {
    const value = cookieValue(request, PHONE_SESSION_COOKIE);
    return value !== null && this.#options.sessionMatches(value);
  }

  #accept(socket: WebSocket): void {
    this.#sockets.add(socket);
    this.#alive.add(socket);
    this.#options.clientsChanged(this.#sockets.size);
    socket.on("error", () => {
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
    for (const socket of this.#sockets) {
      if (!this.#alive.has(socket)) {
        socket.terminate();
        continue;
      }
      this.#alive.delete(socket);
      socket.ping();
    }
  }

  #receive(socket: WebSocket, text: string): void {
    const message = decodePhoneCall(text);
    if (message === null) {
      socket.close(1003, "invalid-message");
      return;
    }
    const send = (encoded: string) => {
      if (socket.readyState === socket.OPEN) {
        socket.send(encoded, (error) => {
          if (error) socket.terminate();
        });
      }
    };
    this.#options.invoke(message.channel, message.payload, {
      done: (value) => send(encodePhoneResult(message.id, { value })),
      failed: (error) => send(encodePhoneResult(message.id, { error })),
    });
  }

  async #route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = requestUrl(request);
    if (url.pathname === "/pair") return this.#pairRoute(request, response, url);
    if (url.pathname === "/__marion/manifest.webmanifest") {
      response.writeHead(200, { "Content-Type": CONTENT_TYPES[".webmanifest"], "Cache-Control": "no-cache" });
      response.end(MANIFEST);
      return;
    }
    if (url.pathname === "/__marion/icon.png") return this.#iconRoute(response);
    if (!this.#authorized(request)) {
      this.#page(response, 401, phonePairingPage("unpaired"));
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405).end();
      return;
    }
    if (url.pathname.startsWith(PHONE_RESOURCE_PREFIX)) return this.#resourceRoute(request, response, url);
    return this.#staticRoute(response, url.pathname);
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
      this.#page(response, 429, phonePairingPage("locked"));
      return;
    }
    const session = this.#options.pair(extractPairingCode(code));
    if (session === null) {
      this.#pairingFailures.push(now);
      this.#page(response, 403, phonePairingPage("refused"));
      return;
    }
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
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    response.end(html);
  }

  async #iconRoute(response: ServerResponse): Promise<void> {
    if (!this.#iconFile) {
      response.writeHead(404).end();
      return;
    }
    const bytes = await readFile(this.#iconFile);
    response.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "max-age=86400" });
    response.end(bytes);
  }

  async #resourceRoute(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const target = phoneResourceUrl(`${url.pathname}${url.search}`);
    if (target === null) {
      response.writeHead(404).end();
      return;
    }
    const range = typeof request.headers.range === "string" ? request.headers.range : null;
    const upstream = await this.#options.fetchResource(target, range);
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
    response.on("close", () => void reader.cancel().catch(() => undefined));
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!response.write(value)) await new Promise((resolveDrain) => response.once("drain", resolveDrain));
    }
    response.end();
  }

  async #staticRoute(response: ServerResponse, pathname: string): Promise<void> {
    const root = resolve(this.#options.rendererDirectory);
    const relative = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/u, "");
    const file = resolve(root, relative);
    if (file !== root && !file.startsWith(`${root}${sep}`)) {
      response.writeHead(404).end();
      return;
    }
    const isIndex = relative === "index.html";
    let bytes: Buffer;
    try {
      bytes = await readFile(file);
    } catch {
      if (extname(relative) !== "") {
        response.writeHead(404).end();
        return;
      }
      return this.#staticRoute(response, "/");
    }
    const headers: Record<string, string> = {
      "Content-Type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": isIndex || relative === PHONE_BRIDGE_FILE ? "no-cache" : "max-age=31536000, immutable",
    };
    if (extname(file) === ".html") {
      headers["Content-Security-Policy"] = APP_CONTENT_SECURITY_POLICY;
      headers["Referrer-Policy"] = "no-referrer";
    }
    response.writeHead(200, headers);
    response.end(isIndex ? injectPhoneShell(bytes.toString("utf8")) : bytes);
  }
}

function extractPairingCode(input: string): string {
  const trimmed = input.trim();
  try {
    const code = new URL(trimmed).searchParams.get("code");
    if (code) return code;
  } catch {
    return trimmed;
  }
  return trimmed;
}
