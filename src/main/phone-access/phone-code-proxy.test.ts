// @vitest-environment node

import { once } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { marionCodeTokenCookieName } from "../marion-code/marion-code-cookies";
import type { PhoneCodePorts } from "./phone-code-origins";
import { PhoneCodeProxy, type PhoneCodeSettings } from "./phone-code-proxy";
import { PHONE_SESSION_COOKIE } from "./phone-server";

const SESSION = "paired-phone-session";
const TOKEN = "canary-token-0123456789abcdef0123456789abcdef";
const PHONE_PORT = 41_001;

interface Seen {
  url: string;
  method: string;
  headers: IncomingMessage["headers"];
}

let upstream: Server;
let upstreamSockets: WebSocketServer;
let upstreamPort = 0;
let seen: Seen[] = [];
let upstreamFrames: string[] = [];
let proxy: PhoneCodeProxy;
let settings: PhoneCodeSettings;
let sessionValid = true;
let connections = 0;
let base = "";
let host = "";

function ports(): PhoneCodePorts {
  return {
    dnsName: "mac.example.ts.net",
    phoneHttpsPort: 10_443,
    phoneLocalPort: PHONE_PORT,
    codeHttpsPort: 10_445,
    codeLocalPort: proxy.port,
  };
}

beforeEach(async () => {
  seen = [];
  upstreamFrames = [];
  settings = { marionCode: true, terminal: false };
  sessionValid = true;
  connections = 0;
  upstream = createServer((request, response) => {
    seen.push({ url: request.url ?? "", method: request.method ?? "", headers: request.headers });
    response.writeHead(200, {
      "content-type": "text/plain",
      "set-cookie": `${marionCodeTokenCookieName(TOKEN)}=${TOKEN}; Path=/`,
      "content-security-policy": "frame-ancestors 'self' marion-app://app http://127.0.0.1:*",
      "x-frame-options": "DENY",
      location: `http://127.0.0.1:${upstreamPort}/next`,
    });
    response.end(`answer ${request.url}`);
  });
  upstreamSockets = new WebSocketServer({ noServer: true });
  upstream.on("upgrade", (request, socket, head) => {
    seen.push({ url: request.url ?? "", method: "UPGRADE", headers: request.headers });
    upstreamSockets.handleUpgrade(request, socket, head, (client) => {
      client.on("message", (data) => {
        upstreamFrames.push(data.toString());
        client.send(`echo ${data.toString()}`);
      });
    });
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const address = upstream.address();
  upstreamPort = typeof address === "object" && address ? address.port : 0;
  proxy = new PhoneCodeProxy({
    sessionMatches: (value) => sessionValid && value === SESSION,
    settings: () => settings,
    ports,
    connection: async () => {
      connections += 1;
      return { baseUrl: `http://127.0.0.1:${upstreamPort}`, token: TOKEN };
    },
  });
  const port = await proxy.start(0);
  base = `http://127.0.0.1:${port}`;
  host = `127.0.0.1:${port}`;
});

afterEach(async () => {
  await proxy.stop();
  upstreamSockets.close();
  upstream.closeAllConnections();
  await new Promise<void>((done) => upstream.close(() => done()));
});

const paired = () => ({ cookie: `${PHONE_SESSION_COOKIE}=${SESSION}; other=1` });

async function get(path: string, headers: Record<string, string> = paired()): Promise<Response> {
  return fetch(`${base}${path}`, { headers, redirect: "manual" });
}

function raw(request: string): Promise<string> {
  return new Promise((resolveRaw, reject) => {
    const socket = connect(Number(new URL(base).port), "127.0.0.1", () => socket.write(request));
    let text = "";
    socket.on("data", (chunk) => {
      text += chunk.toString("utf8");
    });
    socket.on("end", () => resolveRaw(text));
    socket.on("close", () => resolveRaw(text));
    socket.on("error", reject);
  });
}

function openSocket(headers: Record<string, string>): Promise<WebSocket | number> {
  return new Promise((resolveOpen) => {
    const client = new WebSocket(`ws://${host}/ws`, { headers });
    client.once("open", () => resolveOpen(client));
    client.once("unexpected-response", (_request, response) => resolveOpen(response.statusCode ?? 0));
    client.once("error", () => resolveOpen(0));
  });
}

function nextMessage(client: WebSocket): Promise<string> {
  return new Promise((resolveMessage) => client.once("message", (data) => resolveMessage(data.toString())));
}

describe("the Marion Code proxy for a paired phone", () => {
  it("forwards a paired request with the server credential and nothing from the phone", async () => {
    const response = await get("/index.html?x=1");
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("answer /index.html?x=1");
    const forwarded = seen[0];
    expect(forwarded?.headers.cookie).toBe(`${marionCodeTokenCookieName(TOKEN)}=${TOKEN}`);
    expect(forwarded?.headers.host).toBe(`127.0.0.1:${upstreamPort}`);
    expect(JSON.stringify(forwarded?.headers)).not.toContain(SESSION);
  });

  it("removes the server credential, its cookie and its address from every answer", async () => {
    const response = await get("/index.html");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("x-frame-options")).toBeNull();
    expect(response.headers.get("location")).toBe("/next");
    expect(response.headers.get("content-security-policy")).toContain(`frame-ancestors http://127.0.0.1:${PHONE_PORT}`);
    expect(response.headers.get("content-security-policy")).not.toContain("marion-app://app");
    const headerText = JSON.stringify([...response.headers.entries()]);
    expect(headerText).not.toContain(TOKEN);
    expect(headerText).not.toContain(String(upstreamPort));
  });

  it("refuses a request with no pairing cookie or a wrong one, and starts nothing", async () => {
    expect((await get("/", {})).status).toBe(401);
    expect((await get("/", { cookie: `${PHONE_SESSION_COOKIE}=wrong` })).status).toBe(401);
    expect(seen).toEqual([]);
    expect(connections).toBe(0);
  });

  it("refuses a request for another host name", async () => {
    const response = await raw(
      `GET / HTTP/1.1\r\nHost: evil.example:${new URL(base).port}\r\nCookie: ${PHONE_SESSION_COOKIE}=${SESSION}\r\nConnection: close\r\n\r\n`,
    );
    expect(response.startsWith("HTTP/1.1 403")).toBe(true);
    expect(seen).toEqual([]);
  });

  it("refuses changes from another origin and changes with no origin", async () => {
    const send = (origin: string | null) =>
      fetch(`${base}/api/attachments/upload/ticket-1`, {
        method: "POST",
        headers: { ...paired(), ...(origin === null ? {} : { origin }) },
        body: "data",
      });
    expect((await send("https://evil.example")).status).toBe(403);
    expect((await send(`http://127.0.0.1:${PHONE_PORT}`)).status).toBe(403);
    expect((await send(null)).status).toBe(403);
    expect(seen).toEqual([]);
    expect((await send(base)).status).toBe(200);
    expect(seen[0]?.headers.origin).toBe(`http://127.0.0.1:${upstreamPort}`);
  });

  it("refuses path tricks, absolute-form targets and CONNECT", async () => {
    for (const path of ["/a/../api/auth/pairing-token", "/%2e%2e/x", "/a%2fb", "/a%5cb", "//evil.example/x"]) {
      const response = await raw(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
      expect(response.startsWith("HTTP/1.1 400"), path).toBe(true);
    }
    const absolute = await raw(
      `GET http://127.0.0.1:${upstreamPort}/ HTTP/1.1\r\nHost: ${host}\r\nCookie: ${PHONE_SESSION_COOKIE}=${SESSION}\r\nConnection: close\r\n\r\n`,
    );
    expect(absolute.startsWith("HTTP/1.1 400")).toBe(true);
    const tunnel = await raw(`CONNECT 127.0.0.1:${upstreamPort} HTTP/1.1\r\nHost: 127.0.0.1:${upstreamPort}\r\n\r\n`);
    expect(tunnel.startsWith("HTTP/1.1 405")).toBe(true);
    expect(seen).toEqual([]);
  });

  it("keeps server-only and credential routes on the Mac", async () => {
    for (const path of ["/api/auth/pairing-token", "/api/auth/browser-session", "/oauth/token", "/mcp", "/ws/voice"]) {
      expect((await get(path)).status, path).toBe(404);
    }
    expect(seen).toEqual([]);
  });

  it("answers 404 and starts nothing when Marion Code on the phone is off", async () => {
    settings = { marionCode: false, terminal: false };
    expect((await get("/")).status).toBe(404);
    expect(await openSocket({ ...paired(), origin: base })).toBe(404);
    expect(seen).toEqual([]);
    expect(connections).toBe(0);
  });

  it("opens a socket only for a paired phone from its own origin", async () => {
    expect(await openSocket({ origin: base })).toBe(401);
    expect(await openSocket({ ...paired(), origin: "https://evil.example" })).toBe(403);
    expect(await openSocket({ ...paired() })).toBe(403);
    const client = await openSocket({ ...paired(), origin: base });
    expect(client).toBeInstanceOf(WebSocket);
    if (!(client instanceof WebSocket)) return;
    client.send('{"_tag":"Ping"}');
    expect(await nextMessage(client)).toBe('echo {"_tag":"Ping"}');
    const upgrade = seen.find((entry) => entry.method === "UPGRADE");
    expect(upgrade?.headers.cookie).toBe(`${marionCodeTokenCookieName(TOKEN)}=${TOKEN}`);
    client.close();
  });

  it("refuses terminal and Mac-only actions unless the owner allows the terminal", async () => {
    const client = await openSocket({ ...paired(), origin: base });
    if (!(client instanceof WebSocket)) throw new Error("The socket did not open.");
    client.send(JSON.stringify({ _tag: "Request", id: "7", tag: "terminal.open", payload: {}, headers: [] }));
    expect(JSON.parse(await nextMessage(client))).toMatchObject({
      _tag: "Exit",
      requestId: "7",
      exit: { _tag: "Failure" },
    });
    client.send(JSON.stringify({ _tag: "Request", id: "8", tag: "shell.openInEditor", payload: {}, headers: [] }));
    expect(JSON.parse(await nextMessage(client))).toMatchObject({ _tag: "Exit", requestId: "8" });
    expect(upstreamFrames).toEqual([]);
    settings = { marionCode: true, terminal: true };
    client.send(JSON.stringify({ _tag: "Request", id: "9", tag: "terminal.open", payload: {}, headers: [] }));
    expect(await nextMessage(client)).toContain('"terminal.open"');
    client.close();
  });

  it("closes open sockets at once when the pairing is reset", async () => {
    const client = await openSocket({ ...paired(), origin: base });
    if (!(client instanceof WebSocket)) throw new Error("The socket did not open.");
    const closed = once(client, "close");
    sessionValid = false;
    proxy.disconnectAll();
    const [code] = await closed;
    expect(code).toBe(4001);
    expect(proxy.socketCount).toBe(0);
    expect(await openSocket({ ...paired(), origin: base })).toBe(401);
  });
});
