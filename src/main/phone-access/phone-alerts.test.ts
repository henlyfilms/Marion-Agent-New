// @vitest-environment node

import { createECDH, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { UrgentAlert } from "@marion/contracts/ipc";
import { redactText, teeLogLines } from "@marion/logging";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { VoiceApiKeyStore } from "../voice-api-key-store";
import { alertHeaderText } from "./alert-http";
import { phoneAlertSettingsStore } from "./phone-alert-settings";
import { PhoneAlerts } from "./phone-alerts";
import { PushSubscriptionStore } from "./push-subscriptions";
import { generateVapidKeys } from "./web-push";

const alert: UrgentAlert = {
  kind: "blocked",
  title: "Scout needs you",
  body: "A mission is blocked.",
  deepLink: null,
};

let directory = "";
let origin = "";
let answer: { status: number; body: string } = { status: 201, body: "" };
const requests: { headers: IncomingMessage["headers"]; path: string }[] = [];
let close = async () => {};
let stopTee = () => {};

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "marion-phone-alerts-"));
  requests.length = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      requests.push({ headers: request.headers, path: request.url ?? "" });
      response.writeHead(answer.status).end(answer.body);
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
  close = () => new Promise<void>((done) => server.close(() => done()));
});

afterEach(async () => {
  stopTee();
  await close();
  await rm(directory, { recursive: true, force: true });
});

async function phoneAlerts() {
  const cipher = {
    canPersist: () => true,
    encrypt: (value: string) => Buffer.from(value, "utf8"),
    decrypt: (value: Buffer) => value.toString("utf8"),
  };
  const ntfyToken = new VoiceApiKeyStore({ path: join(directory, "ntfy.json"), cipher });
  const vapidKeys = new VoiceApiKeyStore({ path: join(directory, "keys.json"), cipher });
  const settings = phoneAlertSettingsStore(join(directory, "settings.json"));
  const subscriptions = new PushSubscriptionStore(join(directory, "subscriptions.json"));
  await Effect.runPromise(Effect.all([ntfyToken.load(), vapidKeys.load(), settings.load(), subscriptions.load()]));
  const alerts = new PhoneAlerts({
    settings,
    ntfyToken,
    vapidKeys,
    subscriptions,
    fetch: (url, init) => fetch(url, init),
    imessage: { send: () => Effect.void },
    vapidSubject: "https://marionberry.app",
    pushHostAllowed: (url) => url.origin === origin,
    now: () => Date.now(),
    subscriptionsChanged: () => undefined,
  });
  return { alerts, subscriptions, vapidKeys };
}

describe("push key handling", () => {
  it("registers private keys generated on demand or loaded from disk for redaction", async () => {
    const { alerts, vapidKeys } = await phoneAlerts();
    const generated = await Effect.runPromise(alerts.publicKey());
    expect(redactText(generated)).toBe(generated);
    const key = /"privateKey":"([^"]+)"/u.exec(vapidKeys.get() ?? "")?.[1];
    expect(key).toBeTruthy();
    expect(redactText(key ?? "")).toBe("[redacted]");
    const stored = generateVapidKeys();
    await Effect.runPromise(vapidKeys.set(JSON.stringify(stored)));
    expect(await Effect.runPromise(alerts.publicKey())).toBe(stored.publicKey);
    expect(redactText(stored.privateKey)).toBe("[redacted]");
  });
});

describe("the ntfy title header", () => {
  it("sends plain text as it is, with no percent codes", () => {
    expect(alertHeaderText("Scout needs you: 100% done")).toBe("Scout needs you: 100% done");
  });

  it("removes line breaks and control characters", () => {
    expect(alertHeaderText("Scout\r\nAuthorization: x\u0000\u0007 now\u007f")).toBe("Scout Authorization: x now");
  });

  it("uses RFC 2047 words of at most 75 characters for other text", () => {
    const title = `Zoë – ${"日本語のタイトル🙂".repeat(8)}`;
    const header = alertHeaderText(title);
    const words = header.split(" ");
    expect(words.length).toBeGreaterThan(1);
    for (const word of words) {
      expect(word).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/u);
      expect(word.length).toBeLessThanOrEqual(75);
    }
    expect(words.map((word) => Buffer.from(word.slice(10, -2), "base64").toString("utf8")).join("")).toBe(title);
  });

  it("reaches the ntfy server with its spaces", async () => {
    answer = { status: 200, body: "" };
    const { alerts } = await phoneAlerts();
    const current = alerts.settings();
    const { hasToken: _hasToken, ...ntfy } = current.ntfy;
    await Effect.runPromise(
      alerts.setSettings({
        ...current,
        ntfy: { ...ntfy, enabled: true, showDetails: true, serverUrl: origin, topic: "marion-test" },
      }),
    );
    await Effect.runPromise(alerts.urgentAlert(alert));
    expect(requests[0]?.headers.title).toBe("Scout needs you");
  });
});

describe("a push alert that the service refuses", () => {
  it.each([
    [400, "BadJwtToken"],
    [403, "VapidPkHashMismatch"],
  ])("logs status %i, the host and the reason, and no secret", async (status, reason) => {
    for (const more of ["", "long text ".repeat(2_000)]) await refusedAlert(status, reason, more);
  });

  async function refusedAlert(status: number, reason: string, more: string) {
    const lines: string[] = [];
    stopTee = teeLogLines(["phone-alerts"], (line) => lines.push(line));
    const { alerts, subscriptions } = await phoneAlerts();
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const endpoint = `${origin}/push/device-token-Q1W2E3R4T5`;
    const keys = { p256dh: ecdh.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") };
    const publicKey = await Effect.runPromise(alerts.publicKey());
    await Effect.runPromise(alerts.subscribe({ endpoint, keys }));
    answer = {
      status,
      body: JSON.stringify({ reason, endpoint, ...keys, publicKey, more }),
    };
    const report = await Effect.runPromise(alerts.sendTest("push"));
    expect(report.deliveries[0]).toMatchObject({ outcome: "failed" });
    expect(report.deliveries[0]?.detail).toContain(String(status));
    expect(subscriptions.count).toBe(1);
    const log = lines.join("\n");
    expect(log).toContain(reason);
    expect(log).toContain(String(status));
    expect(log).toContain("127.0.0.1");
    for (const secret of [endpoint, "device-token-Q1W2E3R4T5", keys.p256dh, keys.auth, publicKey])
      expect(log).not.toContain(secret);
    const shown = /"answer":"((?:[^"\\]|\\.)*)"/u.exec(log)?.[1];
    expect(JSON.parse(`"${shown}"`).length).toBeLessThanOrEqual(200);
    stopTee();
  }
});
