// @vitest-environment node

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PHONE_BUILD_HEADER, PHONE_UNPAIR_PATH } from "@marion/contracts/ipc";
import {
  decodePhoneClientMessage,
  decodePhoneServerMessage,
  decodePhoneUpload,
  encodePhoneCall,
  encodePhoneMessage,
  PHONE_MESSAGE_LIMIT,
  PHONE_SOCKET_PATH,
  PHONE_UPLOAD_PATH,
} from "@marion/contracts/phone-wire";
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { PhoneReply } from "../trusted-ipc";
import { PHONE_SESSION_COOKIE, PhoneServer } from "./phone-server";

const TOKEN = "pairing-token-for-tests";
const SESSION = "session-for-tests";

let directory = "";
let server: PhoneServer;
let base = "";
const calls: string[] = [];
const tailscaleHost = "mac.example.ts.net:10443";
let downloadCancelled = false;
let sessionValid = true;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "marion-phone-"));
  await writeFile(
    join(directory, "index.html"),
    '<html><head><meta name="viewport" content="x" /></head><body><script type="module" src="/app.js"></script></body></html>',
  );
  calls.length = 0;
  downloadCancelled = false;
  sessionValid = true;
  server = new PhoneServer({
    rendererDirectory: directory,
    trustedOrigin: (host) => (host === tailscaleHost ? `https://${host}` : null),
    localChannel: (channel) =>
      channel === "test:failure"
        ? async () => {
            throw new Error("apiKey=sk-secret-value");
          }
        : null,
    sessionMatches: (value) => sessionValid && value === SESSION,
    pair: (code) => (code === TOKEN ? SESSION : null),
    invoke: (channel: string, payload: unknown, reply: PhoneReply) => {
      calls.push(channel);
      if (channel === "test:pending") return;
      if (channel === "test:size" && payload instanceof Uint8Array) reply.done(payload.byteLength);
      else reply.done({ channel, payload });
    },
    fetchResource: async (url) =>
      url.endsWith("/stream")
        ? new Response(
            new ReadableStream<Uint8Array>({
              pull(controller) {
                controller.enqueue(new Uint8Array(256 * 1024));
              },
              cancel() {
                downloadCancelled = true;
              },
            }),
          )
        : new Response("<script>alert(1)</script>", {
            headers: {
              "content-type": "text/html",
              ...(url.endsWith("/strict") ? { "Content-Security-Policy": "sandbox; default-src 'none'" } : {}),
            },
          }),
    clientsChanged: () => undefined,
    resync: async () => [],
    image: async () => null,
  });
  const port = await server.start(0);
  base = `http://127.0.0.1:${port}`;
});

afterEach(async () => {
  await server.stop();
  await rm(directory, { recursive: true, force: true });
});

const paired = { headers: { cookie: `${PHONE_SESSION_COOKIE}=${SESSION}` } };

function openSocket(headers: Record<string, string>): Promise<WebSocket | "refused"> {
  return new Promise((resolve) => {
    const socket = new WebSocket(`${base.replace("http", "ws")}${PHONE_SOCKET_PATH}`, { headers });
    socket.once("open", () => resolve(socket));
    socket.once("error", () => resolve("refused"));
  });
}

function rawRequest(lines: readonly string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const { hostname, port } = new URL(base);
    const socket = connect(Number(port), hostname, () => socket.write(`${lines.join("\r\n")}\r\n\r\n`));
    let text = "";
    socket.on("data", (chunk: Buffer) => {
      text += chunk.toString("utf8");
    });
    socket.once("error", reject);
    socket.once("close", () => resolve(text));
  });
}

describe("phone server access", () => {
  it("refuses an address it cannot read before sign-in and keeps running", async () => {
    const host = `Host: ${new URL(base).host}`;
    const upgrade = ["Connection: Upgrade", "Upgrade: websocket", "Sec-WebSocket-Version: 13"];
    for (const target of ["//", "http://["]) {
      expect(await rawRequest([`GET ${target} HTTP/1.1`, host, "Connection: close"])).toMatch(/^HTTP\/1\.1 400 /u);
      expect(
        await rawRequest([`GET ${target} HTTP/1.1`, host, ...upgrade, "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ=="]),
      ).toMatch(/^HTTP\/1\.1 403 /u);
    }
    expect(calls).toEqual([]);
    expect((await fetch(`${base}/pair`)).status).toBe(200);
  });

  it("shows only the pairing page before pairing", async () => {
    expect((await fetch(`${base}/`)).status).toBe(401);
    expect((await fetch(`${base}/app.js`)).status).toBe(401);
    expect((await fetch(`${base}/__marion/resource/marion-attachment/file/1`)).status).toBe(401);
  });

  it("never pairs from the URL, a missing origin, a different scheme or a spoofed forwarded host", async () => {
    const query = await fetch(`${base}/pair?code=${TOKEN}`, { redirect: "manual" });
    expect(query.status).toBe(403);
    expect(query.headers.has("set-cookie")).toBe(false);
    const pair = (headers: Record<string, string>) =>
      fetch(`${base}/pair`, {
        method: "POST",
        redirect: "manual",
        headers,
        body: new URLSearchParams({ code: TOKEN }),
      });
    expect((await pair({})).status).toBe(403);
    expect((await pair({ origin: base.replace("http:", "https:") })).status).toBe(403);
    expect(
      (await pair({ origin: "https://other.example.ts.net:10443", "x-forwarded-host": "other.example.ts.net:10443" }))
        .status,
    ).toBe(403);
    expect((await pair({ origin: base, "x-forwarded-host": `${new URL(base).host}, evil.example` })).status).toBe(403);
    expect((await pair({ origin: `http://${tailscaleHost}`, "x-forwarded-host": tailscaleHost })).status).toBe(403);
    const accepted = await pair({ origin: `https://${tailscaleHost}`, "x-forwarded-host": tailscaleHost });
    expect(accepted.status).toBe(303);
    expect(accepted.headers.get("set-cookie")).toContain("Secure");
    expect(
      await openSocket({ ...paired.headers, origin: "https://evil.example", "x-forwarded-host": "evil.example" }),
    ).toBe("refused");
  });

  it("pairs only with the current token and sets an HttpOnly session cookie", async () => {
    const refused = await fetch(`${base}/pair?code=wrong`, { redirect: "manual" });
    expect(refused.status).toBe(403);

    const accepted = await fetch(`${base}/pair`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: base },
      body: new URLSearchParams({ code: `https://mac.example.ts.net:10443/pair?code=${TOKEN}` }),
    });
    expect(accepted.status).toBe(303);
    expect(accepted.headers.get("set-cookie")).toContain(`${PHONE_SESSION_COOKIE}=${SESSION}`);
    expect(accepted.headers.get("set-cookie")).toContain("HttpOnly");
  });

  it("serves the app with the phone bridge and keeps paths inside the renderer folder", async () => {
    const page = await fetch(`${base}/`, paired);
    const html = await page.text();
    expect(page.status).toBe(200);
    expect(html.indexOf("/phone-bridge.js")).toBeLessThan(html.indexOf("/app.js"));
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect((await fetch(`${base}/..%2f..%2f..%2fetc%2fpasswd`, paired)).status).toBe(404);
  });

  it("sandboxes agent files so they cannot act as the app", async () => {
    const resource = await fetch(`${base}/__marion/resource/marion-visual/file/1`, paired);
    expect(resource.headers.get("content-security-policy")).toBe("sandbox");
    const strict = await fetch(`${base}/__marion/resource/marion-visual/file/strict`, paired);
    expect(strict.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(resource.headers.get("x-content-type-options")).toBe("nosniff");
    expect((await fetch(`${base}/__marion/resource/file/etc/passwd`, paired)).status).toBe(404);
  });

  it("keeps the pairing code out of the server request and the page script", async () => {
    const page = await fetch(`${base}/pair`);
    const policy = page.headers.get("content-security-policy") ?? "";
    expect(page.status).toBe(200);
    expect(policy).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'/u);
    expect(policy.split(";").find((part) => part.trim().startsWith("script-src"))).not.toContain("unsafe-inline");
    const accepted = await fetch(`${base}/pair`, {
      method: "POST",
      redirect: "manual",
      headers: { origin: base },
      body: new URLSearchParams({ code: `https://mac.example.ts.net:10443/pair#code=${TOKEN}` }),
    });
    expect(accepted.status).toBe(303);
  });

  it("asks for the short code with the number pad and keeps one Pair button after a wrong code", async () => {
    const page = await (await fetch(`${base}/pair`)).text();
    expect(page).toContain('inputmode="numeric"');
    expect(page).toContain('autocomplete="one-time-code"');
    expect(page).toContain("Settings &#62; Phone");
    expect(page).not.toContain('href="/pair"');
    const refused = await fetch(`${base}/pair`, {
      method: "POST",
      headers: { origin: base },
      body: new URLSearchParams({ code: "1234 5678" }),
    });
    expect(refused.status).toBe(403);
    const refusedPage = await refused.text();
    expect(refusedPage).toContain('inputmode="numeric"');
    expect(refusedPage).not.toContain('href="/pair"');
    expect(refusedPage.match(/class="primary"/g)).toHaveLength(1);
  });

  it("forgets the session of this phone only on a same-origin POST", async () => {
    expect((await fetch(`${base}${PHONE_UNPAIR_PATH}`, paired)).status).toBe(403);
    const foreign = await fetch(`${base}${PHONE_UNPAIR_PATH}`, {
      method: "POST",
      headers: { ...paired.headers, origin: "https://evil.example" },
    });
    expect(foreign.status).toBe(403);
    const own = await fetch(`${base}${PHONE_UNPAIR_PATH}`, {
      method: "POST",
      headers: { ...paired.headers, origin: base },
    });
    expect(own.status).toBe(204);
    expect(own.headers.get("set-cookie")).toContain(`${PHONE_SESSION_COOKIE}=;`);
    expect(own.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("serves the service worker and app icons without a session, but no app files", async () => {
    const worker = await fetch(`${base}/sw.js`);
    expect(worker.status).toBe(200);
    expect(worker.headers.get("service-worker-allowed")).toBe("/");
    expect(await worker.text()).not.toContain(SESSION);
    expect((await fetch(`${base}/__marion/manifest.webmanifest`)).status).toBe(200);
    expect((await fetch(`${base}/__marion/icon-9999.png`)).status).toBe(401);
  });

  it("refuses sockets without a session or from another origin", async () => {
    expect(await openSocket({ origin: base })).toBe("refused");
    expect(await openSocket({ ...paired.headers, origin: "https://evil.example" })).toBe("refused");
    expect(calls).toEqual([]);
  });

  it("forwards calls from a paired socket and returns bytes intact", async () => {
    const socket = await openSocket({ ...paired.headers, origin: base });
    if (socket === "refused") throw new Error("The paired socket was refused.");
    const reply = new Promise<string>((resolve) => socket.once("message", (data) => resolve(data.toString())));
    socket.send(encodePhoneMessage({ t: "call", id: 7, channel: "test:echo", payload: new Uint8Array([1, 2, 3]) }));
    const message = decodePhoneServerMessage(await reply);
    socket.close();

    expect(calls).toEqual(["test:echo"]);
    expect(message).toMatchObject({ t: "result", id: 7, ok: true, value: { channel: "test:echo" } });
    expect(message?.t === "result" && message.value).toMatchObject({ payload: new Uint8Array([1, 2, 3]) });
  });

  it("closes sockets at once when the pairing is reset and runs no later call", async () => {
    const socket = await openSocket({ ...paired.headers, origin: base });
    if (socket === "refused") throw new Error("The paired socket was refused.");
    const closed = new Promise<number>((resolve) => socket.once("close", resolve));
    sessionValid = false;
    server.disconnectAll();
    socket.send(encodePhoneMessage({ t: "call", id: 1, channel: "test:echo", payload: null }));
    expect(await closed).toBe(4001);
    await expect.poll(() => server.clientCount).toBe(0);
    expect(calls).toEqual([]);
  });

  it("drops a reset phone that never answers the close", async () => {
    const socket = await openSocket({ ...paired.headers, origin: base });
    if (socket === "refused") throw new Error("The paired socket was refused.");
    socket.pause();
    server.disconnectAll();
    await expect.poll(() => server.clientCount).toBe(0);
    socket.terminate();
  });

  it("runs no call from an open socket after its session ends", async () => {
    const socket = await openSocket({ ...paired.headers, origin: base });
    if (socket === "refused") throw new Error("The paired socket was refused.");
    const closed = new Promise<number>((resolve) => socket.once("close", resolve));
    sessionValid = false;
    socket.send(encodePhoneMessage({ t: "call", id: 1, channel: "test:echo", payload: null }));
    expect(await closed).toBe(4001);
    expect(calls).toEqual([]);
  });

  it("cancels backpressured streams when the phone disconnects and cancels HEAD bodies", async () => {
    const url = `${base}/__marion/resource/marion-visual/file/stream`;
    const response = await fetch(url, paired);
    await response.body?.cancel();
    await expect.poll(() => downloadCancelled).toBe(true);
    downloadCancelled = false;
    await fetch(url, { ...paired, method: "HEAD" });
    await expect.poll(() => downloadCancelled).toBe(true);
  });

  it("rejects unsafe keys at any nesting depth and malformed binary metadata", () => {
    for (const key of ["__proto__", "prototype", "constructor"]) {
      const payload = `[{"${key}":{"bad":true}}]`;
      expect(decodePhoneClientMessage(`{"t":"call","id":0,"channel":"test","payload":${payload}}`)).toBeNull();
      expect(decodePhoneServerMessage(`{"t":"event","seq":1,"channel":"test","args":${payload}}`)).toBeNull();
    }
    const headerOnly = JSON.stringify({ t: "call", id: 0, channel: "test", payload: "not binary" });
    expect(decodePhoneUpload(new TextEncoder().encode(`${headerOnly}\n`))).toBeNull();
    const emptyFile = JSON.stringify({ t: "call", id: 0, channel: "test", payload: { $marionBytes: 0 } });
    expect(decodePhoneUpload(new TextEncoder().encode(`${emptyFile}\n`))?.payload).toEqual(new Uint8Array(0));
    for (const size of [-1, 0, 1.5, 3, "AA=="]) {
      const header = JSON.stringify({ t: "call", id: 0, channel: "test", payload: { $marionBytes: size } });
      expect(decodePhoneUpload(new TextEncoder().encode(`${header}\nab`))).toBeNull();
    }
  });

  it("keeps large binary calls off the socket and applies session, origin and length checks", async () => {
    const bytes = new Uint8Array(PHONE_MESSAGE_LIMIT + 1);
    const body = encodePhoneCall({ t: "call", id: 44, channel: "test:size", payload: bytes });
    assert.instanceOf(body, Blob);
    const upload = (headers: Record<string, string>, data: Blob | string) =>
      fetch(`${base}${PHONE_UPLOAD_PATH}`, { method: "POST", headers, body: data });
    const same = { ...paired.headers, origin: base };
    expect((await upload({ origin: base }, "missing cookie")).status).toBe(401);
    expect((await upload(paired.headers, "missing origin")).status).toBe(403);
    expect((await upload(same, "wrong format")).status).toBe(415);
    expect((await upload(same, new Blob(["bad"], { type: "application/octet-stream" }))).status).toBe(400);
    expect(calls).toEqual([]);
    const response = await upload(same, body);
    expect(response.status).toBe(200);
    expect(decodePhoneServerMessage(await response.text())).toMatchObject({ id: 44, ok: true, value: bytes.length });
    expect(calls).toEqual(["test:size"]);
  });

  it("releases the upload slot when a phone disconnects before its handler replies", async () => {
    const transfer = (channel: string, signal: AbortSignal) =>
      fetch(`${base}${PHONE_UPLOAD_PATH}`, {
        method: "POST",
        headers: { ...paired.headers, origin: base },
        signal,
        body: encodePhoneCall({ t: "call", id: 9, channel, payload: new Uint8Array([1]) }),
      });
    const client = new AbortController();
    const pending = transfer("test:pending", client.signal);
    await expect.poll(() => calls).toEqual(["test:pending"]);
    const next = () => transfer("test:size", AbortSignal.timeout(3000));
    expect((await next()).status).toBe(429);
    client.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await expect.poll(async () => (await next()).status).toBe(200);
    expect(calls).toEqual(["test:pending", "test:size"]);
  });

  it("redacts local phone errors and closes oversized socket messages", async () => {
    const socket = await openSocket({ ...paired.headers, origin: base });
    if (socket === "refused") throw new Error("The paired socket was refused.");
    const reply = new Promise<string>((resolve) => socket.once("message", (data) => resolve(data.toString())));
    socket.send(encodePhoneMessage({ t: "call", id: 2, channel: "test:failure", payload: null }));
    expect(decodePhoneServerMessage(await reply)).toMatchObject({ ok: false, error: { message: "apiKey=[redacted]" } });
    const closed = new Promise<number>((resolve) => socket.once("close", (code) => resolve(code)));
    socket.send(new Uint8Array(PHONE_MESSAGE_LIMIT + 1));
    expect(await closed).toBe(1009);
    expect(calls).toEqual([]);
  });

  it("names the app build in the page and in the header so a phone can see a new version", async () => {
    const page = await fetch(`${base}/`, paired);
    const build = page.headers.get(PHONE_BUILD_HEADER);
    expect(build).toMatch(/^[A-Za-z0-9_-]{16}$/u);
    expect(await page.text()).toContain(`<meta name="marion-build" content="${build}" />`);
    expect((await fetch(`${base}/`, { ...paired, method: "HEAD" })).headers.get(PHONE_BUILD_HEADER)).toBe(build);
    await writeFile(
      join(directory, "index.html"),
      '<html><head></head><body><script type="module" src="/app-new.js"></script></body></html>',
    );
    const next = (await fetch(`${base}/`, { ...paired, method: "HEAD" })).headers.get(PHONE_BUILD_HEADER);
    expect(next).not.toBeNull();
    expect(next).not.toBe(build);
  });
});
