import assert from "node:assert/strict";
import { createECDH, createPublicKey, randomBytes, verify } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import type { UrgentAlert } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { createIMessageSender } from "../src/main/phone-access/imessage-sender";
import { PhoneAccess, phoneAccessPreferenceStore } from "../src/main/phone-access/phone-access";
import { phoneAlertSettingsStore } from "../src/main/phone-access/phone-alert-settings";
import { PhoneAlerts, type PushPayload } from "../src/main/phone-access/phone-alerts";
import { PhoneCodeProxy } from "../src/main/phone-access/phone-code-proxy";
import { PhoneServer } from "../src/main/phone-access/phone-server";
import { PushSubscriptionStore } from "../src/main/phone-access/push-subscriptions";
import { phoneServiceWorkerSource } from "../src/main/phone-access/service-worker-source";
import { createTailscaleAdapter } from "../src/main/phone-access/tailscale-adapter";
import { deriveWebPushKeys, encryptWebPushPayload } from "../src/main/phone-access/web-push";
import { VoiceApiKeyStore } from "../src/main/voice-api-key-store";
import { FAKE_DNS_NAME, writeFakeTailscale } from "./phone-real-page-harness";

const OUT = resolve(import.meta.dirname, "../.marion-build/phone-push-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-phone-push-"));
const checks: Array<{ name: string; detail?: unknown }> = [];
const report: { checks: typeof checks; passed: boolean; error?: string } = { checks, passed: false };

function check(name: string, detail?: unknown): void {
  checks.push(detail === undefined ? { name } : { name, detail });
}

const cipher = {
  canPersist: () => true,
  encrypt: (value: string) => Buffer.from(value, "utf8"),
  decrypt: (value: Buffer) => value.toString("utf8"),
};
const ICON = Buffer.from("iVBORw0KGgo=", "base64");
const b64 = (text: string) => Buffer.from(text, "base64url");

interface PhoneDevice {
  id: string;
  ecdh: ReturnType<typeof createECDH>;
  auth: Buffer;
}

function newDevice(id: string): PhoneDevice {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return { id, ecdh, auth: randomBytes(16) };
}

async function decryptPush(device: PhoneDevice, body: Buffer): Promise<string> {
  const salt = body.subarray(0, 16);
  const recordSize = body.readUInt32BE(16);
  const idLength = body.readUInt8(20);
  const serverKey = body.subarray(21, 21 + idLength);
  const sealed = body.subarray(21 + idLength);
  assert.equal(recordSize, 4096);
  const { cek, nonce } = deriveWebPushKeys({
    ecdhSecret: device.ecdh.computeSecret(serverKey),
    authSecret: device.auth,
    userAgentPublicKey: device.ecdh.getPublicKey(),
    applicationServerPublicKey: serverKey,
    salt,
  });
  const key = await crypto.subtle.importKey("raw", new Uint8Array(cek), { name: "AES-GCM" }, false, ["decrypt"]);
  const plain = Buffer.from(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(nonce) }, key, new Uint8Array(sealed)),
  );
  assert.equal(plain.at(-1), 0x02, "The last record ends with the 0x02 delimiter.");
  return plain.subarray(0, -1).toString("utf8");
}

function verifyVapid(header: string, origin: string): void {
  const match = /^vapid t=([^,]+), k=([A-Za-z0-9_-]+)$/u.exec(header);
  assert.ok(match, "The push request carries a VAPID header.");
  const [, token = "", publicKey = ""] = match;
  const [head = "", claims = "", signature = ""] = token.split(".");
  const parsedClaims = JSON.parse(b64(claims).toString("utf8"));
  assert.equal(parsedClaims.aud, origin);
  assert.ok(parsedClaims.exp > Date.now() / 1000 && parsedClaims.exp < Date.now() / 1000 + 24 * 3600);
  assert.match(parsedClaims.sub, /^(https:|mailto:)/u);
  const raw = b64(publicKey);
  const key = createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: raw.subarray(1, 33).toString("base64url"),
      y: raw.subarray(33).toString("base64url"),
    },
    format: "jwk",
  });
  assert.ok(
    verify("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, b64(signature)),
    "The VAPID signature is valid.",
  );
}

interface Received {
  path: string;
  headers: IncomingMessage["headers"];
  body: Buffer;
}

const received: Received[] = [];
const standIn = createServer((request, response) => {
  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const path = request.url ?? "/";
    received.push({ path, headers: request.headers, body: Buffer.concat(chunks) });
    if (path.startsWith("/push/gone")) response.writeHead(410).end();
    else if (path.startsWith("/push/missing")) response.writeHead(404).end();
    else response.writeHead(201).end();
  });
});
await new Promise<void>((done) => standIn.listen(0, "127.0.0.1", done));
const address = standIn.address();
const port = typeof address === "object" && address ? address.port : 0;
const origin = `http://127.0.0.1:${port}`;

async function phonePathChecks(): Promise<void> {
  const directory = join(root, "phone");
  await mkdir(directory, { recursive: true });
  const renderer = join(directory, "renderer");
  await mkdir(renderer);
  await writeFile(join(renderer, "index.html"), "<html><head></head><body></body></html>");
  const tailscale = await writeFakeTailscale(join(directory, "tailscale"));
  process.env.MARION_FAKE_TAILSCALE_STATE = tailscale.statePath;
  const keyPath = join(directory, "push-keys.json");
  const devicesPath = join(directory, "push-subscriptions.json");
  const open = async () => {
    const token = new VoiceApiKeyStore({ path: join(directory, "token.json"), cipher });
    const vapidKeys = new VoiceApiKeyStore({ path: keyPath, cipher });
    const settings = phoneAlertSettingsStore(join(directory, "alerts.json"));
    const subscriptions = new PushSubscriptionStore(devicesPath);
    const preference = phoneAccessPreferenceStore(join(directory, "access.json"), true);
    const ntfyToken = new VoiceApiKeyStore({ path: join(directory, "ntfy.json"), cipher });
    await Effect.runPromise(
      Effect.all([
        token.load(),
        vapidKeys.load(),
        settings.load(),
        subscriptions.load(),
        preference.load(),
        ntfyToken.load(),
      ]),
    );
    const alerts = new PhoneAlerts({
      settings,
      ntfyToken,
      vapidKeys,
      subscriptions,
      fetch: (url, init) => fetch(url, init),
      imessage: createIMessageSender(join(root, "fake-osascript")),
      vapidSubject: "https://marionberry.app",
      pushHostAllowed: (url) => url.origin === origin,
      now: () => Date.now(),
      subscriptionsChanged: () => undefined,
    });
    const server = new PhoneServer({
      rendererDirectory: renderer,
      sessionMatches: (value) => access.sessionMatches(value),
      pair: (code) => access.pair(code),
      invoke: (_channel, _payload, reply) => reply.done(null),
      fetchResource: async () => new Response("", { status: 404 }),
      clientsChanged: () => undefined,
      resync: async () => [],
      image: async (request) => (request.kind === "icon" && request.size === 192 ? ICON : null),
    });
    const codeProxy = new PhoneCodeProxy({
      sessionMatches: (value) => access.sessionMatches(value),
      settings: () => access.codeSettings(),
      ports: () => access.codePorts(),
      connection: async () => null,
      refreshHost: async () => false,
    });
    const access: PhoneAccess = new PhoneAccess({
      preference,
      token,
      tailscale: createTailscaleAdapter(tailscale.cli),
      server,
      codeProxy,
      alerts,
      now: () => Date.now(),
      localPort: 0,
      httpsPort: 10_443,
      codeLocalPort: 0,
      codeHttpsPort: 10_445,
      changed: () => undefined,
    });
    await Effect.runPromise(access.start());
    return { access, alerts, server, codeProxy };
  };

  const first = await open();
  const local = `http://127.0.0.1:${first.server.port}`;
  const served = (await tailscale.read()).served;
  assert.deepEqual(served, { "10443": local, "10445": `http://127.0.0.1:${first.codeProxy.port}` });
  const status = await Effect.runPromise(first.access.status());
  assert.equal(status.tailscale, "linked");
  assert.equal(status.url, `https://${FAKE_DNS_NAME}:10443/`);
  check("Tailscale Serve (fake) maps HTTPS port 10443 to the phone server", { served });

  const worker = await fetch(`${local}/sw.js`);
  assert.equal(worker.status, 200);
  assert.match(worker.headers.get("content-type") ?? "", /javascript/u);
  assert.equal(worker.headers.get("service-worker-allowed"), "/");
  const source = await worker.text();
  assert.ok(source.includes('addEventListener("push"') && source.includes('addEventListener("notificationclick"'));
  const manifest = await (await fetch(`${local}/__marion/manifest.webmanifest`)).json();
  assert.equal(manifest.display, "standalone");
  assert.ok(manifest.icons.some((icon: { src: string }) => icon.src === "/__marion/icon-192.png"));
  const icon = await fetch(`${local}/__marion/icon-192.png`);
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get("content-type"), "image/png");
  check("The phone gets /sw.js, the manifest and the 192 px icon with no session");

  const publicKey = await Effect.runPromise(first.alerts.publicKey());
  const device = newDevice("path");
  await Effect.runPromise(
    first.access.pushSubscribe({
      endpoint: `${origin}/push/live/path`,
      keys: { p256dh: device.ecdh.getPublicKey().toString("base64url"), auth: device.auth.toString("base64url") },
    }),
  );
  assert.equal(JSON.parse(await readFile(devicesPath, "utf8")).subscriptions.length, 1);
  await Effect.runPromise(first.access.dispose());

  const second = await open();
  assert.equal(await Effect.runPromise(second.alerts.publicKey()), publicKey, "The push key stays after a restart.");
  assert.equal(second.alerts.pushDevices, 1, "The iPhone stays after a restart.");
  received.length = 0;
  const test = await Effect.runPromise(second.alerts.sendTest("push"));
  assert.deepEqual(test.deliveries, [{ channel: "push", outcome: "sent", devices: 1, detail: null }]);
  const request = received.find((entry) => entry.path === "/push/live/path");
  assert.ok(request, "The push service got the test alert.");
  verifyVapid(String(request.headers.authorization), origin);
  const payload: PushPayload = JSON.parse(await decryptPush(device, request.body));
  assert.ok(payload.title.length > 0 && payload.body.length > 0);
  check("Send test push after a restart: same key, stored iPhone, a valid signature and a readable alert", {
    title: payload.title,
  });

  await Effect.runPromise(second.access.setEnabled(false));
  assert.deepEqual((await tailscale.read()).served, {}, "Phone access off removes the Tailscale mapping.");
  await assert.rejects(fetch(`${local}/sw.js`));
  check("Phone access off removes the Tailscale mapping and stops the server");
}

try {
  const rfcServer = createECDH("prime256v1");
  rfcServer.setPrivateKey(b64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"));
  const rfcAgentPublic = b64("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4");
  const rfcSecret = rfcServer.computeSecret(rfcAgentPublic);
  assert.equal(rfcSecret.toString("base64url"), "kyrL1jIIOHEzg3sM2ZWRHDRB62YACZhhSlknJ672kSs");
  const rfcKeys = deriveWebPushKeys({
    ecdhSecret: rfcSecret,
    authSecret: b64("BTBZMqHH6r4Tts7J_aSIgg"),
    userAgentPublicKey: rfcAgentPublic,
    applicationServerPublicKey: rfcServer.getPublicKey(),
    salt: b64("DGv6ra1nlYgDCS1FRnbzlw"),
  });
  assert.equal(rfcKeys.cek.toString("base64url"), "oIhVW04MRdy2XN9CiKLxTg");
  assert.equal(rfcKeys.nonce.toString("base64url"), "4h_95klXJ5E_qnoN");
  const rfcAgent = createECDH("prime256v1");
  rfcAgent.setPrivateKey(b64("q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"));
  const rfcBody = await encryptWebPushPayload({
    plaintext: Buffer.from("When I grow up, I want to be a watermelon"),
    userAgentPublicKey: rfcAgentPublic,
    authSecret: b64("BTBZMqHH6r4Tts7J_aSIgg"),
    salt: b64("DGv6ra1nlYgDCS1FRnbzlw"),
    applicationServerPrivateKey: b64("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
  });
  assert.equal(rfcBody.length, 86 + 42 + 16);
  assert.equal(
    await decryptPush({ id: "rfc", ecdh: rfcAgent, auth: b64("BTBZMqHH6r4Tts7J_aSIgg") }, rfcBody),
    "When I grow up, I want to be a watermelon",
  );
  check("RFC 8291 example: ECDH secret, CEK, nonce and a round trip match the RFC");

  const ntfyToken = new VoiceApiKeyStore({ path: join(root, "ntfy-token.json"), cipher });
  const vapidKeys = new VoiceApiKeyStore({ path: join(root, "push-keys.json"), cipher });
  const settings = phoneAlertSettingsStore(join(root, "alert-settings.json"));
  const subscriptions = new PushSubscriptionStore(join(root, "push-subscriptions.json"));
  const osascript = join(root, "fake-osascript");
  const sentMessages = join(root, "imessages.txt");
  await writeFile(osascript, `#!/bin/sh\nprintf '%s\\n' "$@" >> "${sentMessages}"\n`, { mode: 0o755 });
  let subscriptionChanges = 0;
  const alerts = new PhoneAlerts({
    settings,
    ntfyToken,
    vapidKeys,
    subscriptions,
    fetch: (url, init) => fetch(url, init),
    imessage: createIMessageSender(osascript),
    vapidSubject: "https://marionberry.app",
    pushHostAllowed: (url) => url.origin === origin,
    now: () => Date.now(),
    subscriptionsChanged: () => {
      subscriptionChanges += 1;
    },
  });
  await Effect.runPromise(Effect.all([ntfyToken.load(), vapidKeys.load(), settings.load(), subscriptions.load()]));

  const refused = await Effect.runPromise(
    Effect.result(alerts.subscribe({ endpoint: "https://evil.example/push", keys: { p256dh: "x", auth: "y" } })),
  );
  assert.equal(refused._tag, "Failure");
  check("A push endpoint outside the push services is refused");

  const publicKey = await Effect.runPromise(alerts.publicKey());
  assert.equal(b64(publicKey).length, 65);
  const storedKeys = await readFile(join(root, "push-keys.json"), "utf8");
  assert.ok(!storedKeys.includes(publicKey), "The push keys are stored through the secret cipher, not in plain JSON.");
  check("VAPID keys are made once and kept in the secret store");

  const devices = [newDevice("live-a"), newDevice("gone"), newDevice("live-b"), newDevice("missing")];
  const endpointOf = (device: PhoneDevice) =>
    `${origin}/push/${device.id === "gone" ? "gone" : device.id === "missing" ? "missing" : "live"}/${device.id}`;
  for (const device of devices) {
    await Effect.runPromise(
      alerts.subscribe({
        endpoint: endpointOf(device),
        keys: { p256dh: device.ecdh.getPublicKey().toString("base64url"), auth: device.auth.toString("base64url") },
      }),
    );
  }
  assert.equal(alerts.pushDevices, 4);

  const alert: UrgentAlert = {
    kind: "action-card",
    title: "Scout",
    body: "Asks you a question",
    deepLink: { agentId: "agent-scout", threadId: "thread-7" },
  };
  const first = await Effect.runPromise(alerts.urgentAlert(alert));
  const push = first.deliveries.find((entry) => entry.channel === "push");
  assert.equal(push?.outcome, "sent");
  assert.equal(push?.devices, 2);
  const pushRequests = received.filter((entry) => entry.path.startsWith("/push/live"));
  assert.equal(pushRequests.length, 2);
  for (const request of pushRequests) {
    assert.equal(request.headers["content-encoding"], "aes128gcm");
    assert.equal(request.headers.urgency, "high");
    verifyVapid(String(request.headers.authorization), origin);
    const device = devices.find((candidate) => request.path.endsWith(`/${candidate.id}`));
    assert.ok(device);
    const payload: PushPayload = JSON.parse(await decryptPush(device, request.body));
    assert.equal(payload.title, "Scout");
    assert.equal(payload.body, "Asks you a question");
    assert.deepEqual(payload.open, { agentId: "agent-scout", threadId: "thread-7" });
    assert.equal(payload.kind, "action-card");
  }
  check("The local push service decrypts each payload and checks the VAPID signature", {
    devices: pushRequests.length,
  });

  assert.equal(alerts.pushDevices, 2);
  assert.deepEqual(
    subscriptions
      .list()
      .map((entry) => entry.endpoint)
      .sort(),
    [endpointOf(devices[0] ?? newDevice("x")), endpointOf(devices[2] ?? newDevice("x"))].sort(),
  );
  const saved = JSON.parse(await readFile(join(root, "push-subscriptions.json"), "utf8"));
  assert.equal(saved.subscriptions.length, 2);
  assert.ok(subscriptionChanges > 0);
  check("Dead subscriptions (404 and 410) are removed from memory and disk");

  const current = alerts.settings();
  const { hasToken: _hasToken, ...ntfyRest } = current.ntfy;
  await Effect.runPromise(
    alerts.setSettings({
      ...current,
      showDetails: false,
      ntfy: { ...ntfyRest, enabled: true, serverUrl: origin, topic: "marion-test", token: "tk_secret" },
      imessage: { enabled: true, recipient: "+15550100", onlyWhenPushFails: true },
    }),
  );
  received.length = 0;
  const quiet = await Effect.runPromise(alerts.urgentAlert({ ...alert, title: "Scout", body: "Private plan text" }));
  const quietPush = received.find((entry) => entry.path.startsWith("/push/live/live-a"));
  assert.ok(quietPush);
  const quietPayload: PushPayload = JSON.parse(await decryptPush(devices[0] ?? newDevice("x"), quietPush.body));
  assert.ok(!JSON.stringify(quietPayload).includes("Scout") && !JSON.stringify(quietPayload).includes("Private"));
  const ntfy = received.find((entry) => entry.path === "/marion-test");
  assert.ok(ntfy, "ntfy got the alert");
  assert.equal(ntfy.headers.authorization, "Bearer tk_secret");
  assert.ok(!String(ntfy.headers.title).includes("%20"), "The ntfy title has no percent codes.");
  assert.ok(!ntfy.body.toString().includes("Private") && !String(ntfy.headers.title).includes("Scout"));
  assert.equal(quiet.deliveries.find((entry) => entry.channel === "imessage")?.outcome, "skipped");
  check("With details off, push and ntfy carry only the kind of alert; iMessage waits while push works");

  await Effect.runPromise(alerts.forgetDevices());
  const fallback = await Effect.runPromise(alerts.urgentAlert({ ...alert, kind: "blocked" }));
  assert.equal(fallback.deliveries.find((entry) => entry.channel === "imessage")?.outcome, "sent");
  const messageArgs = (await readFile(sentMessages, "utf8")).trim().split("\n");
  assert.ok(messageArgs.includes("+15550100"));
  assert.ok(messageArgs.some((line) => line.includes("blocked")));
  check("iMessage is sent through the stand-in osascript only when push reaches no iPhone", {
    lastLines: messageArgs.slice(-2),
  });

  const testNtfy = await Effect.runPromise(alerts.sendTest("ntfy"));
  const testIMessage = await Effect.runPromise(alerts.sendTest("imessage"));
  const testPush = await Effect.runPromise(alerts.sendTest("push"));
  assert.equal(testNtfy.deliveries[0]?.outcome, "sent");
  assert.equal(testIMessage.deliveries[0]?.outcome, "sent");
  assert.equal(testPush.deliveries[0]?.outcome, "skipped");
  check("Send test alert works for ntfy and iMessage, and says when no iPhone gets push", {
    push: testPush.deliveries[0]?.detail,
  });

  await phonePathChecks();

  const opened: string[] = [];
  const posted: unknown[] = [];
  const shown: Array<{ title: string; options: { data: unknown } }> = [];
  const listeners = new Map<string, (event: unknown) => void>();
  const waits: Promise<unknown>[] = [];
  let clients: Array<{ url: string; focus: () => Promise<unknown>; postMessage: (message: unknown) => void }> = [];
  const scope = {
    location: new URL("https://mac.example.ts.net:10443/"),
    registration: {
      showNotification: async (title: string, options: { data: unknown }) => {
        shown.push({ title, options });
      },
    },
    clients: {
      claim: async () => undefined,
      matchAll: async () => clients,
      openWindow: async (url: string) => {
        opened.push(url);
        return null;
      },
    },
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
  };
  runInNewContext(phoneServiceWorkerSource("e2e", "Marion Agent"), { self: scope, caches: {}, fetch, URL });
  const pushBody = { title: "Scout", body: "Asks you a question", tag: "t", open: alert.deepLink, kind: "action-card" };
  listeners.get("push")?.({
    data: { json: () => pushBody },
    waitUntil: (promise: Promise<unknown>) => waits.push(promise),
  });
  await Promise.all(waits);
  assert.equal(shown[0]?.title, "Scout");
  const notification = { data: shown[0]?.options.data, close: () => undefined };
  listeners.get("notificationclick")?.({ notification, waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
  await Promise.all(waits);
  const link = opened[0] ?? "";
  const hash = new URLSearchParams(link.split("#")[1] ?? "").get("marion-open");
  assert.deepEqual(JSON.parse(hash ?? "null"), alert.deepLink);
  clients = [{ url: "/", focus: async () => clients[0], postMessage: (message) => posted.push(message) }];
  listeners.get("notificationclick")?.({ notification, waitUntil: (promise: Promise<unknown>) => waits.push(promise) });
  await Promise.all(waits);
  assert.deepEqual(JSON.parse(JSON.stringify(posted[0])), { type: "marion:open-alert", open: alert.deepLink });
  check("Tapping an alert opens the Action Card: a new window gets the deep link, an open app gets a message", {
    openedUrl: link,
  });

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  standIn.close();
  await rm(root, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} phone-push-e2e: ${checks.length} checks\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
