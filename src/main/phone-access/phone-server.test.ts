// @vitest-environment node

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PHONE_BUILD_HEADER, PHONE_UNPAIR_PATH } from "@marion/contracts/ipc";
import { decodePhoneServerMessage, encodePhoneMessage, PHONE_SOCKET_PATH } from "@marion/contracts/phone-wire";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import type { PhoneReply } from "../trusted-ipc";
import { PHONE_SESSION_COOKIE, PhoneServer } from "./phone-server";

const TOKEN = "pairing-token-for-tests";
const SESSION = "session-for-tests";

let directory = "";
let server: PhoneServer;
let base = "";
const calls: string[] = [];

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "marion-phone-"));
  await writeFile(
    join(directory, "index.html"),
    '<html><head><meta name="viewport" content="x" /></head><body><script type="module" src="/app.js"></script></body></html>',
  );
  calls.length = 0;
  server = new PhoneServer({
    rendererDirectory: directory,
    sessionMatches: (value) => value === SESSION,
    pair: (code) => (code === TOKEN ? SESSION : null),
    invoke: (channel: string, payload: unknown, reply: PhoneReply) => {
      calls.push(channel);
      reply.done({ channel, payload });
    },
    fetchResource: async () => new Response("<script>alert(1)</script>", { headers: { "content-type": "text/html" } }),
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

describe("phone server access", () => {
  it("shows only the pairing page before pairing", async () => {
    expect((await fetch(`${base}/`)).status).toBe(401);
    expect((await fetch(`${base}/app.js`)).status).toBe(401);
    expect((await fetch(`${base}/__marion/resource/marion-attachment/file/1`)).status).toBe(401);
  });

  it("pairs only with the current token and sets an HttpOnly session cookie", async () => {
    const refused = await fetch(`${base}/pair?code=wrong`, { redirect: "manual" });
    expect(refused.status).toBe(403);

    const accepted = await fetch(`${base}/pair`, {
      method: "POST",
      redirect: "manual",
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
    expect(resource.headers.get("content-security-policy")).toContain("sandbox");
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
    const refused = await fetch(`${base}/pair`, { method: "POST", body: new URLSearchParams({ code: "1234 5678" }) });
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
