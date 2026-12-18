import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import type { Duplex } from "node:stream";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import { marionCodeTokenCookieName } from "../marion-code/marion-code-cookies";
import { codeSiteForCodeHost, forwardedHost, type PhoneCodePorts, type PhoneCodeSite } from "./phone-code-origins";
import {
  filterPhoneCodeFrame,
  type PhoneCodeTarget,
  phoneCodePathAllowed,
  phoneCodeRefusalFrame,
  phoneCodeTarget,
} from "./phone-code-policy";
import { phoneSessionCookie } from "./phone-server";

const logger = createMarionLogger("phone-code-proxy");

const BODY_LIMIT = 64 * 1024 * 1024;
const FRAME_LIMIT = 64 * 1024 * 1024;
const SOCKET_LIMIT = 24;
const REQUEST_LIMIT = 128;
const HEADERS_TIMEOUT_MS = 20_000;
const REQUEST_TIMEOUT_MS = 10 * 60_000;
const UPSTREAM_IDLE_MS = 10 * 60_000;
const HANDSHAKE_TIMEOUT_MS = 15_000;
const PING_INTERVAL_MS = 30_000;
const BUFFER_HIGH = 8 * 1024 * 1024;
const BUFFER_LOW = 1024 * 1024;
const PAIRING_RESET_CODE = 4001;
const SERVICE_RESTART_CODE = 1012;
const POLICY_CODE = 1008;
const PHONE_CLIENT_HEADER = "x-marion-agent-phone";

const READ_METHODS = new Set(["GET", "HEAD"]);

const DROPPED_REQUEST_HEADERS = new Set([
  "host",
  "cookie",
  "authorization",
  "proxy-authorization",
  "proxy-authenticate",
  "proxy-connection",
  "origin",
  "referer",
  "connection",
  "keep-alive",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "forwarded",
  "x-real-ip",
  "dpop",
  "expect",
]);

const DROPPED_REQUEST_PREFIXES = ["x-forwarded-", "tailscale-", "sec-websocket-", "sec-fetch-", "cf-"] as const;

const FORWARDED_RESPONSE_HEADERS = [
  "content-type",
  "content-length",
  "content-encoding",
  "content-range",
  "content-disposition",
  "content-language",
  "accept-ranges",
  "cache-control",
  "etag",
  "expires",
  "last-modified",
  "vary",
  "date",
  "retry-after",
] as const;

export interface PhoneCodeConnection {
  readonly baseUrl: string;
  readonly token: string;
}

export interface PhoneCodeSettings {
  readonly marionCode: boolean;
  readonly terminal: boolean;
}

export interface PhoneCodeProxyOptions {
  readonly sessionMatches: (cookieValue: string) => boolean;
  readonly settings: () => PhoneCodeSettings;
  readonly ports: () => PhoneCodePorts;
  readonly connection: () => Promise<PhoneCodeConnection | null>;
  readonly refreshHost: () => Promise<boolean>;
}

type Gate =
  | { readonly ok: true; readonly site: PhoneCodeSite; readonly target: PhoneCodeTarget; readonly session: string }
  | { readonly ok: false; readonly status: number; readonly reason: string };

interface SocketPair {
  readonly upstream: WebSocket;
  readonly session: string;
  alive: boolean;
}

function refuse(status: number, reason: string): Gate {
  return { ok: false, status, reason };
}

const STATUS_TEXT: Readonly<Record<number, string>> = {
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  413: "Payload Too Large",
  426: "Upgrade Required",
  502: "Bad Gateway",
  503: "Service Unavailable",
};

function rejectSocket(socket: Duplex, status: number): void {
  if (socket.writable)
    socket.end(
      `HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? "Error"}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
    );
  socket.destroy();
}

function sendableCloseCode(code: number): number {
  if (code === 1000 || code === 1001 || code === 1003) return code;
  if (code >= 1007 && code <= 1014) return code;
  if (code >= 3000 && code <= 4999) return code;
  return SERVICE_RESTART_CODE;
}

function connectionTokens(headers: IncomingHttpHeaders): Set<string> {
  const value = headers.connection;
  const text = typeof value === "string" ? value : "";
  return new Set(
    text
      .split(",")
      .map((token) => token.trim().toLowerCase())
      .filter((token) => token.length > 0),
  );
}

function upstreamHeaders(
  headers: IncomingHttpHeaders,
  connection: PhoneCodeConnection,
  upstream: URL,
): OutgoingHttpHeaders {
  const named = connectionTokens(headers);
  const result: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (value === undefined || DROPPED_REQUEST_HEADERS.has(lower) || named.has(lower)) continue;
    if (DROPPED_REQUEST_PREFIXES.some((prefix) => lower.startsWith(prefix))) continue;
    result[lower] = value;
  }
  result.host = upstream.host;
  result.cookie = `${marionCodeTokenCookieName(connection.token)}=${connection.token}`;
  result[PHONE_CLIENT_HEADER] = "1";
  if (headers.origin !== undefined) result.origin = upstream.origin;
  return result;
}

function contentSecurityPolicy(site: PhoneCodeSite): string {
  return [`frame-ancestors ${site.phoneOrigin}`, "object-src 'none'", "base-uri 'self'", "form-action 'self'"].join(
    "; ",
  );
}

function localLocation(value: string, upstream: URL): string | null {
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  try {
    const parsed = new URL(value);
    return parsed.origin === upstream.origin ? `${parsed.pathname}${parsed.search}` : null;
  } catch {
    return null;
  }
}

function downstreamHeaders(
  headers: IncomingHttpHeaders,
  site: PhoneCodeSite,
  upstream: URL,
): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = {};
  for (const name of FORWARDED_RESPONSE_HEADERS) {
    const value = headers[name];
    if (value !== undefined) result[name] = value;
  }
  const location = typeof headers.location === "string" ? localLocation(headers.location, upstream) : null;
  if (location !== null) result.location = location;
  result["content-security-policy"] = contentSecurityPolicy(site);
  result["x-content-type-options"] = "nosniff";
  result["referrer-policy"] = "no-referrer";
  result["cross-origin-resource-policy"] = "same-origin";
  return result;
}

function requestedProtocols(request: IncomingMessage): string[] {
  const header = request.headers["sec-websocket-protocol"];
  if (typeof header !== "string") return [];
  return header
    .split(",")
    .map((protocol) => protocol.trim())
    .filter((protocol) => protocol.length > 0);
}

function rawBytes(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return data;
}

export class PhoneCodeProxy {
  readonly #options: PhoneCodeProxyOptions;
  readonly #pairs = new Map<WebSocket, SocketPair>();
  readonly #chosenProtocols = new WeakMap<IncomingMessage, string>();
  #server: Server | null = null;
  #socketServer: WebSocketServer | null = null;
  #ping: ReturnType<typeof setInterval> | null = null;
  #port: number | null = null;
  #active = 0;

  constructor(options: PhoneCodeProxyOptions) {
    this.#options = options;
  }

  get port(): number | null {
    return this.#port;
  }

  get socketCount(): number {
    return this.#pairs.size;
  }

  async start(port: number): Promise<number> {
    if (this.#server && this.#port !== null) return this.#port;
    const socketServer = new WebSocketServer({
      noServer: true,
      maxPayload: FRAME_LIMIT,
      perMessageDeflate: false,
      handleProtocols: (_protocols, request) => this.#chosenProtocols.get(request) ?? false,
    });
    socketServer.on("error", (error) => logger.warn("The Marion Code phone socket server failed.", toLogValue(error)));
    const server = createServer({ maxHeaderSize: 16 * 1024 }, (request, response) => {
      void this.#route(request, response).catch((error: unknown) => {
        logger.warn("A Marion Code phone request failed.", toLogValue(error));
        if (!response.headersSent) response.writeHead(502).end();
        else response.destroy();
      });
    });
    server.headersTimeout = HEADERS_TIMEOUT_MS;
    server.requestTimeout = REQUEST_TIMEOUT_MS;
    server.keepAliveTimeout = 5_000;
    server.on("clientError", (_error, socket) => rejectSocket(socket, 400));
    server.on("connect", (_request, socket) => rejectSocket(socket, 405));
    server.on("upgrade", (request, socket, head) => {
      socket.on("error", (error) => logger.debug("A Marion Code phone socket failed.", toLogValue(error)));
      void this.#upgrade(request, socket, head).catch((error: unknown) => {
        logger.warn("A Marion Code phone connection failed.", toLogValue(error));
        rejectSocket(socket, 502);
      });
    });
    server.on("error", (error) => logger.error("The Marion Code phone server failed.", toLogValue(error)));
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
    this.disconnectAll(PAIRING_RESET_CODE);
    this.#socketServer?.close();
    this.#socketServer = null;
    const server = this.#server;
    this.#server = null;
    this.#port = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }

  disconnectAll(code = PAIRING_RESET_CODE): void {
    for (const [client, pair] of this.#pairs) {
      client.close(code, "phone-access-changed");
      client.terminate();
      pair.upstream.terminate();
    }
    this.#pairs.clear();
    this.#server?.closeAllConnections();
  }

  #gate(request: IncomingMessage, upgrade: boolean): Gate {
    const target = phoneCodeTarget(request.url);
    if (target === null) return refuse(400, "target");
    const method = request.method ?? "";
    const site = codeSiteForCodeHost(this.#options.ports(), forwardedHost(request.headers));
    if (site === null) return refuse(403, "host");
    if (!this.#options.settings().marionCode) return refuse(404, "off");
    const session = phoneSessionCookie(request);
    if (session === null || !this.#options.sessionMatches(session)) return refuse(401, "session");
    const origin = request.headers.origin;
    if (origin !== undefined && origin !== site.codeOrigin) return refuse(403, "origin");
    if (origin === undefined && (upgrade || !READ_METHODS.has(method))) return refuse(403, "origin");
    if (request.headers["sec-fetch-site"] === "cross-site") return refuse(403, "site");
    if (upgrade ? method !== "GET" || target.path !== "/ws" : !phoneCodePathAllowed(method, target.path))
      return refuse(404, "path");
    return { ok: true, site, target, session };
  }

  async #checkedGate(request: IncomingMessage, upgrade: boolean): Promise<Gate> {
    const gate = this.#gate(request, upgrade);
    if (gate.ok || gate.reason !== "host" || !(await this.#options.refreshHost())) return gate;
    return this.#gate(request, upgrade);
  }

  #stillAllowed(session: string): boolean {
    return this.#options.settings().marionCode && this.#options.sessionMatches(session);
  }

  async #route(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const gate = await this.#checkedGate(request, false);
    if (!gate.ok) {
      logger.info("A Marion Code phone request was refused.", { reason: gate.reason, status: gate.status });
      response.writeHead(gate.status, { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }).end();
      request.resume();
      return;
    }
    if (this.#active >= REQUEST_LIMIT) {
      response.writeHead(503, { "Retry-After": "2" }).end();
      request.resume();
      return;
    }
    const connection = await this.#options.connection();
    if (response.destroyed || request.destroyed) return;
    if (!this.#stillAllowed(gate.session)) {
      response.writeHead(401, { "Cache-Control": "no-store" }).end();
      request.resume();
      return;
    }
    if (connection === null) {
      response.writeHead(503, { "Retry-After": "2", "Cache-Control": "no-store" }).end();
      request.resume();
      return;
    }
    this.#active += 1;
    let counted = true;
    const release = () => {
      if (!counted) return;
      counted = false;
      this.#active -= 1;
    };
    const upstream = new URL(connection.baseUrl);
    const outgoing = httpRequest({
      host: upstream.hostname,
      port: Number(upstream.port),
      method: request.method,
      path: gate.target.target,
      headers: upstreamHeaders(request.headers, connection, upstream),
      timeout: UPSTREAM_IDLE_MS,
    });
    response.on("close", () => {
      release();
      outgoing.destroy();
    });
    outgoing.on("timeout", () => outgoing.destroy(new Error("The Marion Code answer took too long.")));
    outgoing.on("error", (error) => {
      logger.warn("Marion Code did not answer a phone request.", toLogValue(error));
      if (!response.headersSent) response.writeHead(502, { "Cache-Control": "no-store" }).end();
      else response.destroy();
    });
    outgoing.on("response", (incoming) => {
      response.writeHead(incoming.statusCode ?? 502, downstreamHeaders(incoming.headers, gate.site, upstream));
      incoming.pipe(response);
      incoming.on("error", () => response.destroy());
    });
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= BODY_LIMIT) return;
      outgoing.destroy();
      if (!response.headersSent) response.writeHead(413, { Connection: "close" }).end();
      request.destroy();
    });
    request.pipe(outgoing);
  }

  async #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const gate = await this.#checkedGate(request, true);
    if (!gate.ok) {
      logger.info("A Marion Code phone connection was refused.", { reason: gate.reason, status: gate.status });
      rejectSocket(socket, gate.status);
      return;
    }
    if (this.#pairs.size >= SOCKET_LIMIT) {
      rejectSocket(socket, 503);
      return;
    }
    const connection = await this.#options.connection();
    if (socket.destroyed) return;
    if (!this.#stillAllowed(gate.session)) {
      rejectSocket(socket, 401);
      return;
    }
    if (connection === null) {
      rejectSocket(socket, 503);
      return;
    }
    const base = new URL(connection.baseUrl);
    const protocols = requestedProtocols(request);
    const upstream = new WebSocket(`ws://${base.host}${gate.target.target}`, protocols, {
      headers: upstreamHeaders(request.headers, connection, base),
      perMessageDeflate: false,
      maxPayload: FRAME_LIMIT,
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
    });
    upstream.once("unexpected-response", (upstreamRequest, upstreamResponse) => {
      rejectSocket(socket, upstreamResponse.statusCode ?? 502);
      upstreamResponse.resume();
      upstreamRequest.destroy();
    });
    const failedBeforeJoin = (error: Error) => {
      logger.warn("Marion Code refused a phone connection.", toLogValue(error));
      rejectSocket(socket, 502);
    };
    upstream.once("error", failedBeforeJoin);
    socket.once("close", () => {
      if (upstream.readyState === WebSocket.CONNECTING) upstream.terminate();
    });
    upstream.once("open", () => {
      const socketServer = this.#socketServer;
      if (socket.destroyed || socketServer === null || !this.#stillAllowed(gate.session)) {
        upstream.terminate();
        rejectSocket(socket, 401);
        return;
      }
      if (upstream.protocol.length > 0) this.#chosenProtocols.set(request, upstream.protocol);
      socketServer.handleUpgrade(request, socket, head, (client) => {
        upstream.off("error", failedBeforeJoin);
        this.#join(client, upstream, gate.session);
      });
    });
  }

  #join(client: WebSocket, upstream: WebSocket, session: string): void {
    const pair: SocketPair = { upstream, session, alive: true };
    this.#pairs.set(client, pair);
    const relay = (from: WebSocket, to: WebSocket, data: RawData | string, binary: boolean) => {
      if (to.readyState !== WebSocket.OPEN) return;
      to.send(data, { binary }, (error) => {
        if (error) {
          to.terminate();
          from.terminate();
          return;
        }
        if (to.bufferedAmount < BUFFER_LOW && from.isPaused) from.resume();
      });
      if (to.bufferedAmount > BUFFER_HIGH && !from.isPaused) from.pause();
    };
    client.on("message", (data, binary) => {
      if (!this.#stillAllowed(session)) {
        client.close(PAIRING_RESET_CODE, "phone-access-changed");
        upstream.terminate();
        return;
      }
      const frame = filterPhoneCodeFrame(rawBytes(data), this.#options.settings().terminal);
      if (frame.close) {
        logger.warn("The phone sent a Marion Code message that the proxy cannot read.", { binary });
        client.close(POLICY_CODE, "policy");
        upstream.terminate();
        return;
      }
      for (const refusal of frame.refused) {
        logger.info("A Marion Code action from the phone was refused.", { action: refusal.tag });
        relay(
          upstream,
          client,
          phoneCodeRefusalFrame(refusal.id, sourceText("error.connector.phoneMarionCodeRefused")),
          false,
        );
      }
      if (frame.forward !== null) relay(client, upstream, frame.forward, false);
    });
    upstream.on("message", (data, binary) =>
      relay(upstream, client, binary ? data : rawBytes(data).toString("utf8"), binary),
    );
    client.on("pong", () => {
      pair.alive = true;
    });
    client.on("close", (code) => {
      this.#pairs.delete(client);
      if (upstream.readyState === WebSocket.OPEN) upstream.close(sendableCloseCode(code));
      else upstream.terminate();
    });
    upstream.on("close", (code) => {
      if (client.readyState === WebSocket.OPEN) client.close(sendableCloseCode(code));
      this.#pairs.delete(client);
    });
    client.on("error", (error) => {
      logger.debug("A Marion Code phone socket failed.", toLogValue(error));
      client.terminate();
      upstream.terminate();
    });
    upstream.on("error", (error) => {
      logger.warn("The Marion Code socket for a phone failed.", toLogValue(error));
      client.close(SERVICE_RESTART_CODE);
      upstream.terminate();
    });
  }

  #checkAlive(): void {
    for (const [client, pair] of this.#pairs) {
      if (!pair.alive || !this.#stillAllowed(pair.session)) {
        client.terminate();
        pair.upstream.terminate();
        this.#pairs.delete(client);
        continue;
      }
      pair.alive = false;
      client.ping();
    }
  }
}
