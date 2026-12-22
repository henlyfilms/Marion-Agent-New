// @vitest-environment node

import { once } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { connect } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { marionCodeTokenCookieName } from "../marion-code/marion-code-cookies";
import type { PhoneCodePorts } from "./phone-code-origins";
import { phoneCodePathAllowed } from "./phone-code-policy";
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
let dnsName: string | null = "mac.example.ts.net";
let refreshes = 0;
let connectionGate: Promise<void> | null = null;
let base = "";
let host = "";

function ports(): PhoneCodePorts {
  return {
    dnsName,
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
  dnsName = "mac.example.ts.net";
  refreshes = 0;
  connectionGate = null;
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
      if (connectionGate !== null) await connectionGate;
      return { baseUrl: `http://127.0.0.1:${upstreamPort}`, token: TOKEN };
    },
    refreshHost: async () => {
      refreshes += 1;
      if (dnsName !== null) return false;
      dnsName = "mac.example.ts.net";
      return true;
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

function closeCode(client: WebSocket): Promise<number> {
  return new Promise((resolveClose) => client.once("close", (code) => resolveClose(code)));
}

async function pairedSocket(): Promise<WebSocket> {
  const client = await openSocket({ ...paired(), origin: base });
  if (!(client instanceof WebSocket)) throw new Error("The socket did not open.");
  return client;
}

interface TerminalFields {
  readonly id?: string | null | { readonly nested: number };
  readonly isNotification?: boolean;
}

const terminalOpen = (fields: TerminalFields) =>
  JSON.stringify({ _tag: "Request", tag: "terminal.open", payload: {}, headers: [], ...fields });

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

  it("marks every upstream request as a phone and lets no phone remove the mark", async () => {
    await get("/a", { ...paired(), "x-marion-agent-phone": "0", connection: "x-marion-agent-phone" });
    expect(seen.at(-1)?.headers["x-marion-agent-phone"]).toBe("1");
    const client = await openSocket({ ...paired(), origin: base, "x-marion-agent-phone": "0" });
    expect(client).toBeInstanceOf(WebSocket);
    if (client instanceof WebSocket) client.close();
    expect(seen.find((entry) => entry.method === "UPGRADE")?.headers["x-marion-agent-phone"]).toBe("1");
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
    for (const path of [
      "/api/auth/pairing-token",
      "/api/auth/browser-session",
      "/oauth/token",
      "/mcp",
      "/ws/voice",
      "/%61pi/auth/pairing-token",
      "/API/auth/pairing-token",
      "/%41PI/auth/pairing-token",
      "/api//auth/pairing-token",
      "/OAuth/token",
      "/%6dcp",
      "/MCP/",
      "/.Well-Known/oauth-authorization-server",
      "/WS",
    ]) {
      expect((await get(path)).status, path).toBe(404);
    }
    expect((await get("/api/%zz")).status).toBe(400);
    expect(seen).toEqual([]);
    expect((await get("/assets/Api%20Notes.js")).status).toBe(200);
    expect((await get("/api/assets/ticket/My%20File.PNG")).status).toBe(200);
    expect(seen.map((entry) => entry.url)).toEqual(["/assets/Api%20Notes.js", "/api/assets/ticket/My%20File.PNG"]);
  });

  it("reads the path as a server could read it before it decides", () => {
    for (const path of [
      "//api/auth/x",
      "/./api/auth/x",
      "/a/../api/auth/x",
      "/a/%2e%2e/api/x",
      "/api/assets/../auth/x",
    ])
      expect(phoneCodePathAllowed("GET", path), path).toBe(false);
    for (const path of ["/%", "/%zz", "/api/assets/%ff"]) expect(phoneCodePathAllowed("GET", path), path).toBe(false);
    for (const path of ["/", "/index.html", "/apiary", "/api/assets/a.png"])
      expect(phoneCodePathAllowed("GET", path), path).toBe(true);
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

  it("reads a binary frame like a text frame and refuses the terminal in it", async () => {
    const blocked = await pairedSocket();
    blocked.send(Buffer.from(terminalOpen({ id: "2" })), { binary: true });
    expect(JSON.parse(await nextMessage(blocked))).toMatchObject({ _tag: "Exit", requestId: "2" });
    blocked.close();
    expect(upstreamFrames).toEqual([]);

    settings = { marionCode: true, terminal: true };
    const allowed = await pairedSocket();
    allowed.send(Buffer.from(terminalOpen({ id: "3" })), { binary: true });
    expect(await nextMessage(allowed)).toContain('"terminal.open"');
    expect(JSON.parse(upstreamFrames[0] ?? "")).toMatchObject({ tag: "terminal.open", id: "3" });
    allowed.close();
  });

  it("closes the socket for a refused action that has no id", async () => {
    for (const fields of [
      {},
      { id: null },
      { id: { nested: 1 } },
      { isNotification: true, id: "" },
    ] satisfies TerminalFields[]) {
      const client = await pairedSocket();
      const closed = closeCode(client);
      client.send(terminalOpen(fields));
      expect(await closed, JSON.stringify(fields)).toBe(1008);
    }
    expect(upstreamFrames).toEqual([]);

    settings = { marionCode: true, terminal: true };
    const allowed = await pairedSocket();
    allowed.send(terminalOpen({ isNotification: true }));
    expect(await nextMessage(allowed)).toContain('"isNotification":true');
    allowed.close();
  });

  it("closes the socket for a frame the proxy cannot read", async () => {
    const frames: (string | Buffer)[] = [
      "{not json",
      Buffer.from([0xff, 0xfe, 0x00]),
      "42",
      '"text"',
      "[1]",
      '{"_tag":"Unknown"}',
      '{"tag":"terminal.open"}',
      '{"_tag":"Request","id":"1","tag":7}',
      '{"_tag":"Request","id":"1"}',
      '[{"_tag":"Ping"},{"_tag":"Request","id":"1","tag":["terminal.open"]}]',
    ];
    for (const frame of frames) {
      const client = await pairedSocket();
      const closed = closeCode(client);
      client.send(frame);
      expect(await closed, String(frame)).toBe(1008);
    }
    expect(upstreamFrames).toEqual([]);
  });

  it("forwards allowed actions and only them, as the proxy read them", async () => {
    const client = await pairedSocket();
    client.send(
      JSON.stringify([
        { _tag: "Request", id: "1", tag: "orchestration.getThreadTitles", payload: {}, headers: [] },
        { _tag: "Request", id: "2", tag: "server.updateSettings", payload: { patch: {} }, headers: [] },
        { _tag: "Ack", requestId: "1" },
      ]),
    );
    const answers = [await nextMessage(client), await nextMessage(client)];
    expect(answers.some((answer) => answer.includes('"requestId":"2"') && answer.includes('"Exit"'))).toBe(true);
    const forwarded = JSON.parse(upstreamFrames[0] ?? "null");
    expect(forwarded).toEqual([
      { _tag: "Request", id: "1", tag: "orchestration.getThreadTitles", payload: {}, headers: [] },
      { _tag: "Ack", requestId: "1" },
    ]);
    client.close();
  });

  it("checks the pairing again after Marion Code starts", async () => {
    let release = () => {};
    connectionGate = new Promise<void>((done) => {
      release = done;
    });
    const answer = fetch(`${base}/api/auth/websocket-ticket`, {
      method: "POST",
      headers: { ...paired(), origin: base },
      body: "{}",
    });
    await vi.waitFor(() => expect(connections).toBeGreaterThan(0));
    sessionValid = false;
    release();
    expect((await answer).status).toBe(401);
    expect(seen).toEqual([]);

    sessionValid = true;
    connections = 0;
    connectionGate = new Promise<void>((done) => {
      release = done;
    });
    const socket = openSocket({ ...paired(), origin: base });
    await vi.waitFor(() => expect(connections).toBeGreaterThan(0));
    sessionValid = false;
    release();
    expect(await socket).toBe(401);
    expect(seen).toEqual([]);
  });

  it("reads the Tailscale name again when it is not known yet", async () => {
    dnsName = null;
    const tailscaleHost = { "x-forwarded-host": "mac.example.ts.net:10445" };
    const response = await get("/", { ...paired(), ...tailscaleHost });
    expect(response.status).toBe(200);
    expect(refreshes).toBe(1);
    expect((await get("/", { ...paired(), "x-forwarded-host": "evil.example:10445" })).status).toBe(403);
    expect(refreshes).toBe(2);
  });
});
