import { randomInt, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve, sep } from "node:path";
import type { Duplex } from "node:stream";
import { pipeline } from "node:stream/promises";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { TEAM_PROTOCOL_V1_WEBSOCKET } from "@openbot/contracts/team-protocol";
import { encodeTeamCapabilitiesV10, TEAM_CURRENT_CAPABILITIES } from "@openbot/contracts/team-protocol/current";
import { isSyncClientMessage } from "@openbot/contracts/team-protocol/sync-v1";
import {
  encodeTeamProtocolV1ClientEvent,
  TEAM_APP_VERSION_HEADER,
  TEAM_CAPABILITIES_HEADER,
  TEAM_PROTOCOL_VERSION_HEADER,
} from "@openbot/contracts/team-protocol/v1";
import type { TeamProtocolV2Json } from "@openbot/contracts/team-protocol/v2";
import { TEAM_ABSENT_CAPABILITIES_HEADER, TEAM_PROTOCOL_V10 } from "@openbot/contracts/team-protocol/v10";
import type { Logger } from "@openbot/logging";
import { Effect, Schema } from "effect";
import type * as Ws from "ws";
import { listenLoopbackExact } from "./listen-loopback";
import { type PersonalWebDevice, type PersonalWebDevices, personalWebDeviceName } from "./personal-web-devices";
import { forwardedEventFrame, forwardedRequestBody, forwardedResponseBody } from "./team-forwarded-codec";

const requireModule = createRequire(import.meta.url);
const webSockets: typeof Ws = requireModule(join(dirname(requireModule.resolve("ws/package.json")), "index.js"));

export const PERSONAL_WEB_DEFAULT_PORT = 47917;
const PERSONAL_WEB_TOKEN_PROTOCOL = "personal-token.";
const SESSION_LIFETIME_MS = 12 * 60 * 60_000;
const SESSION_RENEW_MARGIN_MS = 10 * 60_000;
const PAIRING_LIFETIME_MS = 3 * 60_000;
const JSON_BODY_LIMIT = 4 * 1024 * 1024;
const UPLOAD_BODY_LIMIT = 200 * 1024 * 1024;
const EVENT_MESSAGE_LIMIT = 1024 * 1024;
const PEER_CAPABILITIES: ReadonlySet<string> = new Set(TEAM_CURRENT_CAPABILITIES);

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

export class PersonalWebGatewayError extends Schema.TaggedError<PersonalWebGatewayError>()("PersonalWebGatewayError", {
  cause: Schema.Defect(),
}) {}

interface PersonalWebOwner {
  membershipId: string;
  userId: string;
}

interface PersonalWebTeamApi {
  port(): number | null;
  appVersion(): string;
  serverName(): string | null;
  owner(): PersonalWebOwner | null;
  openSession(input: { sessionId: string; membershipId: string; userId: string; role: "owner"; expiresAt: number }): {
    sessionToken: string;
  };
  closeSession(sessionId: string): void;
}

interface PersonalWebGatewayOptions {
  port: number;
  staticRoot: string;
  devices: PersonalWebDevices;
  teamApi: PersonalWebTeamApi;
  approvePairing: (request: { deviceName: string; code: string }) => Promise<boolean>;
  allowedHosts?: readonly string[];
  logger: Logger;
  now?: () => number;
}

interface DeviceSession {
  sessionId: string;
  sessionToken: string;
  expiresAt: number;
  port: number;
}

interface Pairing {
  id: string;
  code: string;
  deviceName: string;
  state: "pending" | "approved" | "denied";
  token: string | null;
  expiresAt: number;
}

class GatewayRefusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

function hostName(request: IncomingMessage): string {
  const host = request.headers.host ?? "";
  const parsed = URL.parse(`http://${host}`);
  return parsed?.hostname.toLowerCase() ?? "";
}

function bearer(value: string | undefined): string {
  if (!value?.startsWith("Bearer ")) return "";
  return value.slice("Bearer ".length).trim();
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
  });
  response.end(text);
}

function refuse(response: ServerResponse, status: number, code: string): void {
  if (response.headersSent) {
    response.destroy();
    return;
  }
  sendJson(response, status, { code });
}

async function* webStreamChunks(body: ReadableStream<Uint8Array>): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += part.length;
    if (size > limit) throw new GatewayRefusal(413, "body_too_large");
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}

async function readJson(request: IncomingMessage): Promise<TeamProtocolV2Json> {
  const body = await readBody(request, JSON_BODY_LIMIT);
  if (body.length === 0) return {};
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new GatewayRefusal(400, "invalid_json");
  }
}

function forwardHeaders(session: DeviceSession, appVersion: string, contentType: string | null) {
  const forwarded = encodeTeamCapabilitiesV10([...TEAM_CURRENT_CAPABILITIES]);
  return {
    Authorization: `Bearer ${session.sessionToken}`,
    ...(contentType ? { "Content-Type": contentType } : {}),
    [TEAM_PROTOCOL_VERSION_HEADER]: String(TEAM_PROTOCOL_V10),
    [TEAM_APP_VERSION_HEADER]: appVersion,
    [TEAM_CAPABILITIES_HEADER]: forwarded.capabilities.join(","),
    ...(forwarded.absent.length ? { [TEAM_ABSENT_CAPABILITIES_HEADER]: forwarded.absent.join(",") } : {}),
    "X-OpenBot-WebRTC-Session": session.sessionId,
  };
}

export class PersonalWebGateway {
  readonly #options: PersonalWebGatewayOptions;
  readonly #sessions = new Map<string, DeviceSession>();
  readonly #pairings = new Map<string, Pairing>();
  readonly #sockets = new webSockets.WebSocketServer({ noServer: true, maxPayload: EVENT_MESSAGE_LIMIT });
  readonly #staticRoot: string;
  #server: Server | null = null;
  #port: number | null = null;

  constructor(options: PersonalWebGatewayOptions) {
    this.#options = options;
    this.#staticRoot = resolve(options.staticRoot);
  }

  port(): number | null {
    return this.#port;
  }

  readonly start = Effect.fn("PersonalWebGateway.start")(function* (this: PersonalWebGateway) {
    if (this.#port !== null) return this.#port;
    const server = createServer((request, response) => void this.#handle(request, response));
    server.on("upgrade", (request, socket, head) => this.#upgrade(request, socket, head));
    const port = yield* Effect.tryPromise({
      try: () =>
        listenLoopbackExact(server, () => new Error("The personal web gateway has no port."), this.#options.port),
      catch: (cause) => new PersonalWebGatewayError({ cause }),
    });
    this.#server = server;
    this.#port = port;
    return port;
  });

  readonly stop = Effect.fn("PersonalWebGateway.stop")(function* (this: PersonalWebGateway) {
    const server = this.#server;
    this.#server = null;
    this.#port = null;
    for (const client of this.#sockets.clients) client.terminate();
    for (const session of this.#sessions.values()) this.#options.teamApi.closeSession(session.sessionId);
    this.#sessions.clear();
    this.#pairings.clear();
    if (!server) return;
    yield* Effect.callback<void>((resume) => {
      server.close(() => resume(Effect.void));
      server.closeAllConnections();
    });
  });

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  #trustedHost(request: IncomingMessage): boolean {
    const name = hostName(request);
    if (name === "127.0.0.1" || name === "localhost") return true;
    if (name.endsWith(".ts.net")) return true;
    return this.#options.allowedHosts?.includes(name) ?? false;
  }

  #sameOrigin(request: IncomingMessage): boolean {
    const origin = request.headers.origin;
    if (!origin) return true;
    const forwarded = request.headers["x-forwarded-host"];
    const hosts = [request.headers.host, ...(Array.isArray(forwarded) ? forwarded : [forwarded])].filter(
      (value): value is string => Boolean(value),
    );
    return hosts.some((host) => origin === `https://${host}` || origin === `http://${host}`);
  }

  #device(request: IncomingMessage): PersonalWebDevice | null {
    return this.#options.devices.find(bearer(request.headers.authorization));
  }

  #session(device: PersonalWebDevice): DeviceSession {
    const api = this.#options.teamApi;
    const port = api.port();
    const owner = api.owner();
    if (port === null || owner === null) throw new GatewayRefusal(503, "host_not_ready");
    const now = this.#now();
    const current = this.#sessions.get(device.id);
    if (current && current.port === port && current.expiresAt - SESSION_RENEW_MARGIN_MS > now) return current;
    if (current) api.closeSession(current.sessionId);
    const sessionId = `personal-web-${randomUUID()}`;
    const expiresAt = now + SESSION_LIFETIME_MS;
    const { sessionToken } = api.openSession({
      sessionId,
      membershipId: owner.membershipId,
      userId: owner.userId,
      role: "owner",
      expiresAt,
    });
    const session = { sessionId, sessionToken, expiresAt, port };
    this.#sessions.set(device.id, session);
    return session;
  }

  async #handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    try {
      if (!this.#trustedHost(request)) throw new GatewayRefusal(421, "unknown_host");
      const url = new URL(request.url ?? "/", "http://personal.invalid");
      const method = request.method ?? "GET";
      if (url.pathname.startsWith("/personal/") || url.pathname.startsWith("/v1/")) {
        if (!this.#sameOrigin(request)) throw new GatewayRefusal(403, "cross_origin");
        if (url.pathname.startsWith("/personal/")) await this.#personal(method, url, request, response);
        else await this.#forward(method, url, request, response);
        return;
      }
      if (method !== "GET" && method !== "HEAD") throw new GatewayRefusal(405, "method_not_allowed");
      await this.#static(url.pathname, method, response);
    } catch (error) {
      if (error instanceof GatewayRefusal) {
        refuse(response, error.status, error.code);
        return;
      }
      this.#options.logger.warn("A personal web request failed.", {
        reason: error instanceof Error ? error.name : "unknown",
      });
      refuse(response, 502, "host_request_failed");
    }
  }

  async #personal(method: string, url: URL, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const api = this.#options.teamApi;
    if (method === "GET" && url.pathname === "/personal/status") {
      const device = this.#device(request);
      sendJson(response, 200, {
        paired: device !== null,
        ready: api.port() !== null && api.owner() !== null,
        serverName: api.serverName() ?? "",
        deviceName: device?.name ?? null,
      });
      return;
    }
    if (method === "POST" && url.pathname === "/personal/pair") {
      const body = await readJson(request);
      sendJson(response, 200, this.#startPairing(isDynamicRecord(body) ? body.deviceName : undefined));
      return;
    }
    const pairingId = url.pathname.startsWith("/personal/pair/") ? url.pathname.slice("/personal/pair/".length) : "";
    if (method === "GET" && pairingId) {
      sendJson(response, 200, this.#pairingState(pairingId));
      return;
    }
    if (method === "POST" && url.pathname === "/personal/forget") {
      const device = this.#device(request);
      if (!device) throw new GatewayRefusal(401, "not_paired");
      const session = this.#sessions.get(device.id);
      if (session) api.closeSession(session.sessionId);
      this.#sessions.delete(device.id);
      await this.#options.devices.remove(device.id);
      sendJson(response, 200, {});
      return;
    }
    throw new GatewayRefusal(404, "not_found");
  }

  #startPairing(name: unknown): { pairingId: string; code: string; expiresAt: number } {
    const now = this.#now();
    for (const [id, pairing] of this.#pairings) if (pairing.expiresAt <= now) this.#pairings.delete(id);
    if ([...this.#pairings.values()].some((pairing) => pairing.state === "pending"))
      throw new GatewayRefusal(409, "pairing_busy");
    const pairing: Pairing = {
      id: randomUUID(),
      code: String(randomInt(0, 1_000_000)).padStart(6, "0"),
      deviceName: personalWebDeviceName(name),
      state: "pending",
      token: null,
      expiresAt: now + PAIRING_LIFETIME_MS,
    };
    this.#pairings.set(pairing.id, pairing);
    void this.#options
      .approvePairing({ deviceName: pairing.deviceName, code: pairing.code })
      .then(async (allowed) => {
        if (this.#pairings.get(pairing.id) !== pairing || pairing.expiresAt <= this.#now()) return;
        if (!allowed) {
          pairing.state = "denied";
          return;
        }
        const { token } = await this.#options.devices.add(pairing.deviceName, new Date(this.#now()));
        pairing.token = token;
        pairing.state = "approved";
        this.#options.logger.info("A personal web device was paired.");
      })
      .catch(() => {
        pairing.state = "denied";
      });
    return { pairingId: pairing.id, code: pairing.code, expiresAt: pairing.expiresAt };
  }

  #pairingState(pairingId: string): { state: Pairing["state"] | "expired"; token?: string } {
    const pairing = this.#pairings.get(pairingId);
    if (!pairing || pairing.expiresAt <= this.#now()) {
      if (pairing) this.#pairings.delete(pairingId);
      return { state: "expired" };
    }
    if (pairing.state !== "approved" || !pairing.token) return { state: pairing.state };
    this.#pairings.delete(pairingId);
    return { state: "approved", token: pairing.token };
  }

  async #forward(method: string, url: URL, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const device = this.#device(request);
    if (!device) throw new GatewayRefusal(401, "not_paired");
    if (url.pathname === TEAM_API_ROUTES.events) throw new GatewayRefusal(426, "upgrade_required");
    const session = this.#session(device);
    const path = `${url.pathname}${url.search}`;
    const contentType = request.headers["content-type"] ?? "";
    const isJson = contentType.includes("json");
    let body: string | Uint8Array<ArrayBuffer> | undefined;
    if (method !== "GET" && method !== "HEAD") {
      if (isJson || !contentType) {
        const current = await readJson(request);
        body = forwardedRequestBody(method, path, current, PEER_CAPABILITIES, TEAM_PROTOCOL_V10);
      } else {
        body = new Uint8Array(await readBody(request, UPLOAD_BODY_LIMIT));
      }
    }
    const upstream = await fetch(`http://127.0.0.1:${session.port}${path}`, {
      method,
      headers: forwardHeaders(
        session,
        this.#options.teamApi.appVersion(),
        body === undefined ? null : isJson || !contentType ? "application/json" : contentType,
      ),
      ...(body === undefined ? {} : { body }),
      redirect: "error",
    });
    const upstreamType = upstream.headers.get("content-type") ?? "";
    const disposition = upstream.headers.get("content-disposition");
    const isFile = disposition?.startsWith("attachment;") ?? false;
    if (upstream.status === 204) {
      sendJson(response, 200, {});
      return;
    }
    if (!upstream.ok) {
      const failure = upstreamType.includes("json") ? await upstream.json().catch(() => null) : null;
      await upstream.body?.cancel().catch(() => undefined);
      const record = isDynamicRecord(failure) ? failure : null;
      sendJson(response, upstream.status, {
        code: isString(record?.code) ? record.code : "team_api_error",
        error: isString(record?.error) ? record.error : null,
      });
      return;
    }
    if (isFile || !upstreamType.includes("json")) {
      const length = upstream.headers.get("content-length");
      response.writeHead(upstream.status, {
        "Content-Type": upstreamType || "application/octet-stream",
        "Cache-Control": "no-store",
        ...(disposition ? { "Content-Disposition": disposition } : {}),
        ...(length ? { "Content-Length": length } : {}),
      });
      if (!upstream.body) {
        response.end();
        return;
      }
      await pipeline(webStreamChunks(upstream.body), response);
      return;
    }
    const wire = await upstream.json();
    sendJson(
      response,
      upstream.status,
      forwardedResponseBody(method, path, upstream.status, wire, PEER_CAPABILITIES, TEAM_PROTOCOL_V10),
    );
  }

  async #static(pathname: string, method: string, response: ServerResponse): Promise<void> {
    const relative = decodeURIComponent(pathname).replace(/^\/+/u, "") || "index.html";
    let file = resolve(this.#staticRoot, relative);
    if (file !== this.#staticRoot && !file.startsWith(`${this.#staticRoot}${sep}`))
      throw new GatewayRefusal(404, "not_found");
    let info = await stat(file).catch(() => null);
    if (!info?.isFile()) {
      if (extname(relative)) throw new GatewayRefusal(404, "not_found");
      file = join(this.#staticRoot, "index.html");
      info = await stat(file).catch(() => null);
      if (!info?.isFile()) throw new GatewayRefusal(503, "app_not_built");
    }
    const extension = extname(file).toLowerCase();
    const isShell = extension === ".html" || extension === ".webmanifest";
    response.writeHead(200, {
      "Content-Type": CONTENT_TYPES[extension] ?? "application/octet-stream",
      "Content-Length": info.size,
      "Cache-Control": isShell ? "no-cache" : "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      ...(extension === ".html"
        ? {
            "Content-Security-Policy":
              "default-src 'self'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
          }
        : {}),
    });
    if (method === "HEAD") {
      response.end();
      return;
    }
    await pipeline(createReadStream(file), response);
  }

  #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const reject = (status: string) => {
      socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    };
    const url = URL.parse(request.url ?? "/", "http://personal.invalid");
    if (!url || url.pathname !== TEAM_API_ROUTES.events) {
      reject("404 Not Found");
      return;
    }
    if (!this.#trustedHost(request) || !this.#sameOrigin(request)) {
      reject("403 Forbidden");
      return;
    }
    const offered = (request.headers["sec-websocket-protocol"] ?? "").split(",").map((value) => value.trim());
    const token = offered.find((value) => value.startsWith(PERSONAL_WEB_TOKEN_PROTOCOL));
    const device = token ? this.#options.devices.find(token.slice(PERSONAL_WEB_TOKEN_PROTOCOL.length)) : null;
    if (!device) {
      reject("401 Unauthorized");
      return;
    }
    let session: DeviceSession;
    try {
      session = this.#session(device);
    } catch {
      reject("503 Service Unavailable");
      return;
    }
    this.#sockets.handleUpgrade(request, socket, head, (client) => this.#relayEvents(client, session));
  }

  #relayEvents(client: Ws.WebSocket, session: DeviceSession): void {
    const upstream = new webSockets.WebSocket(
      `ws://127.0.0.1:${session.port}${TEAM_API_ROUTES.events}`,
      [TEAM_PROTOCOL_V1_WEBSOCKET, `openbot-token.${session.sessionToken}`],
      { headers: { "X-OpenBot-WebRTC-Session": session.sessionId }, maxPayload: 64 * 1024 * 1024 },
    );
    let sequence = 1;
    const close = () => {
      if (client.readyState === webSockets.WebSocket.OPEN) client.close(1011, "host closed");
      if (upstream.readyState === webSockets.WebSocket.OPEN || upstream.readyState === webSockets.WebSocket.CONNECTING)
        upstream.terminate();
    };
    upstream.once("open", () => {
      upstream.send(
        encodeTeamProtocolV1ClientEvent({
          type: "agent-event-scope",
          includeConversations: true,
          capabilities: [...TEAM_CURRENT_CAPABILITIES],
        }),
      );
      if (client.readyState === webSockets.WebSocket.OPEN) client.send(JSON.stringify({ kind: "ready" }));
    });
    upstream.on("message", (data, binary) => {
      if (binary || client.readyState !== webSockets.WebSocket.OPEN) return;
      try {
        client.send(forwardedEventFrame(JSON.parse(data.toString()), sequence, PEER_CAPABILITIES));
        sequence += 1;
      } catch {
        return;
      }
    });
    client.on("message", (data, binary) => {
      if (binary || upstream.readyState !== webSockets.WebSocket.OPEN) return;
      try {
        const control = JSON.parse(data.toString());
        if (isSyncClientMessage(control)) upstream.send(JSON.stringify(control));
      } catch {
        return;
      }
    });
    upstream.once("error", close);
    upstream.once("close", close);
    client.once("error", close);
    client.once("close", close);
  }
}
