import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { WebhookRelayConnection, WebhookRelayStatus } from "@marion/contracts/ipc";
import {
  WEBHOOK_DELIVERY_BODY_BYTES_LIMIT,
  type WebhookDeliveryStatus,
} from "@marion/contracts/webhook-relay-protocol";
import { Effect } from "effect";
import { WebSocketServer } from "ws";
import { type BunWebhookRelay, startBunWebhookRelay } from "../relay/src/bun-server";
import type { RelayHostState } from "../relay/src/relay-core";
import type { WebhookIngressDelivery } from "../src/main/host-events-service";
import { WebhookRelayClient, type WebhookRelayTiming } from "../src/main/webhook-relay-client";
import {
  signGitHubWebhookBody,
  signWebhookBody,
  verifyGitHubWebhookSignature,
  verifyStandardWebhookSignature,
  verifyWebhookSignature,
} from "../src/main/webhook-security";

const repository = join(dirname(fileURLToPath(import.meta.url)), "..");
const reportPath = join(repository, ".marion-build", "webhook-relay-e2e.json");
const WAIT_LIMIT_MS = 15_000;
const TOKEN = randomBytes(32).toString("hex");
const SECRET = `whsec_${randomBytes(32).toString("base64")}`;
const ROUTE = randomUUID();

interface Check {
  name: string;
  expected: number | string;
  actual: number | string;
}

const report: { status: "running" | "pass" | "fail"; checks: Check[]; received: string[]; reason?: string } = {
  status: "running",
  checks: [],
  received: [],
};

function check(name: string, expected: number | string, actual: number | string): void {
  report.checks.push({ name, expected, actual });
  assert.equal(actual, expected, name);
}

function within<A>(label: string, promise: Promise<A>): Promise<A> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out: ${label}`)), WAIT_LIMIT_MS);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

class Signal<A> {
  #waiters: Array<{ matches: (value: A) => boolean; resolve: (value: A) => void }> = [];

  emit(value: A): void {
    const pending = this.#waiters;
    this.#waiters = [];
    for (const waiter of pending) {
      if (waiter.matches(value)) waiter.resolve(value);
      else this.#waiters.push(waiter);
    }
  }

  next(label: string, matches: (value: A) => boolean): Promise<A> {
    return within(label, new Promise((resolve) => this.#waiters.push({ matches, resolve })));
  }
}

const relayHost = new Signal<RelayHostState>();
const clientStatus = new Signal<WebhookRelayStatus>();

function fakeReceive(delivery: WebhookIngressDelivery): Effect.Effect<{ status: WebhookDeliveryStatus }> {
  return Effect.sync(() => {
    if (delivery.routeId !== ROUTE) return { status: 404 };
    try {
      if (delivery.format === "standard-webhooks") verifyStandardWebhookSignature(SECRET, delivery, delivery.signature);
      else if (delivery.format === "github") verifyGitHubWebhookSignature(SECRET, delivery, delivery.signature);
      else verifyWebhookSignature(SECRET, delivery, delivery.signature);
    } catch {
      return { status: 401 };
    }
    report.received.push(`${delivery.format ?? "marion"}:${delivery.event ?? ""}`);
    return { status: 202 };
  });
}

function startRelay(port: number): BunWebhookRelay {
  return startBunWebhookRelay({
    token: TOKEN,
    port,
    hostname: "127.0.0.1",
    onHostChange: (state) => relayHost.emit(state),
  });
}

function hostClient(
  changed: (status: WebhookRelayStatus) => void,
  timing: Partial<WebhookRelayTiming> = {},
): WebhookRelayClient {
  return new WebhookRelayClient({
    receive: fakeReceive,
    changed,
    timing: { firstRetryMs: 50, maxRetryMs: 400, pingIntervalMs: 1_000, pongTimeoutMs: 1_000, ...timing },
  });
}

function nextHello(server: WebSocketServer): Promise<void> {
  return new Promise((resolve) => server.once("connection", (socket) => socket.once("message", () => resolve())));
}

async function checkSilentRelay(): Promise<void> {
  const silentRelay = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const silent = new Signal<WebhookRelayStatus>();
  const client = hostClient((status) => silent.emit(status), { readyTimeoutMs: 100, firstRetryMs: 60_000 });
  try {
    await within("silent relay starts", once(silentRelay, "listening"));
    const address = silentRelay.address();
    assert.ok(typeof address === "object" && address !== null);
    const hello = within("silent relay gets the sign-in", nextHello(silentRelay));
    const gaveUp = silent.next("client gives up on a silent relay", settledAs("offline"));
    client.configure({ url: `http://127.0.0.1:${address.port}`, token: TOKEN });
    await hello;
    check("a relay that never says ready is offline", "offline", (await gaveUp).connection);
  } finally {
    await Effect.runPromise(client.dispose());
    for (const socket of silentRelay.clients) socket.terminate();
    silentRelay.close();
  }
}

function post(url: string, headers: Record<string, string>, body: string): Promise<number> {
  return fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body }).then(
    (response) => response.status,
  );
}

function marionHeaders(body: string, secret = SECRET): Record<string, string> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const deliveryId = randomUUID();
  return {
    "x-marion-timestamp": timestamp,
    "x-marion-delivery-id": deliveryId,
    "x-marion-signature": signWebhookBody(secret, timestamp, deliveryId, new TextEncoder().encode(body)),
  };
}

function standardHeaders(body: string): Record<string, string> {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const id = `msg_${randomUUID()}`;
  const key = Buffer.from(SECRET.slice("whsec_".length), "base64");
  const signature = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return { "webhook-id": id, "webhook-timestamp": timestamp, "webhook-signature": `v1,${signature}` };
}

function githubHeaders(body: string, secret = SECRET): Record<string, string> {
  return {
    "x-github-event": "pull_request",
    "x-github-delivery": randomUUID(),
    "x-hub-signature-256": signGitHubWebhookBody(secret, new TextEncoder().encode(body)),
  };
}

const connected = (status: WebhookRelayStatus) => status.connection === "connected";
const settledAs = (connection: WebhookRelayConnection) => (status: WebhookRelayStatus) =>
  status.connection === connection;

let relay = startRelay(0);
const port = relay.port;
const base = `http://127.0.0.1:${port}`;
let client: WebhookRelayClient | null = null;
let intruder: WebhookRelayClient | null = null;

try {
  const marionBody = JSON.stringify({ type: "order.paid", data: { id: 1 } });
  const routeUrl = `${base}/v1/webhooks/${ROUTE}`;
  check("no host answers 503", 503, await post(routeUrl, marionHeaders(marionBody), marionBody));

  const firstConnect = clientStatus.next("client connects", connected);
  client = hostClient((status) => clientStatus.emit(status));
  client.configure({ url: base, token: TOKEN });
  await firstConnect;
  const routesSent = relayHost.next("relay has the route", (state) => state.routeIds.includes(ROUTE));
  const url = await Effect.runPromise(client.registerRoute(ROUTE));
  check("route URL", routeUrl, url);
  await routesSent;

  check("Marion format accepted", 202, await post(routeUrl, marionHeaders(marionBody), marionBody));
  check(
    "Marion bad signature",
    401,
    await post(routeUrl, marionHeaders(marionBody, "whsec_wrong-secret-0123456789"), marionBody),
  );
  check("Standard Webhooks accepted", 202, await post(routeUrl, standardHeaders(marionBody), marionBody));
  const githubBody = JSON.stringify({ action: "opened", number: 7 });
  check("GitHub accepted", 202, await post(routeUrl, githubHeaders(githubBody), githubBody));
  check(
    "GitHub bad signature",
    401,
    await post(routeUrl, githubHeaders(githubBody, "another-secret-0123456789"), githubBody),
  );
  check("unknown route", 404, await post(`${base}/v1/webhooks/${randomUUID()}`, marionHeaders(marionBody), marionBody));
  const large = JSON.stringify({ type: "big", data: "x".repeat(WEBHOOK_DELIVERY_BODY_BYTES_LIMIT) });
  check("body over 64 KiB", 413, await post(routeUrl, marionHeaders(large), large));
  check("missing signature headers", 401, await post(routeUrl, {}, marionBody));

  const routeRemoved = relayHost.next("relay drops the route", (state) => !state.routeIds.includes(ROUTE));
  await Effect.runPromise(client.revokeRoute(ROUTE));
  await routeRemoved;
  check("revoked route", 404, await post(routeUrl, marionHeaders(marionBody), marionBody));
  const routeBack = relayHost.next("relay has the route again", (state) => state.routeIds.includes(ROUTE));
  await Effect.runPromise(client.registerRoute(ROUTE));
  await routeBack;

  const unauthorized = new Signal<WebhookRelayStatus>();
  const refused = unauthorized.next("wrong token is refused", settledAs("unauthorized"));
  intruder = hostClient((status) => unauthorized.emit(status));
  intruder.configure({ url: base, token: "wrong-token-0123456789abcdef" });
  await refused;
  await Effect.runPromise(intruder.dispose());
  check("wrong token does not replace the host", 202, await post(routeUrl, marionHeaders(marionBody), marionBody));

  await checkSilentRelay();

  const lost = clientStatus.next("client sees the relay stop", (status) => status.connection !== "connected");
  await relay.stop();
  await lost;
  const back = clientStatus.next("client reconnects", connected);
  const routesBack = relayHost.next("routes are sent again", (state) => state.routeIds.includes(ROUTE));
  relay = startRelay(port);
  await back;
  await routesBack;
  check("accepted after reconnect", 202, await post(routeUrl, marionHeaders(marionBody), marionBody));

  const gone = relayHost.next("relay sees the host leave", (state) => !state.authenticated);
  await Effect.runPromise(client.dispose());
  client = null;
  await gone;
  check("host gone answers 503", 503, await post(routeUrl, marionHeaders(marionBody), marionBody));
  check(
    "received deliveries",
    "marion:,standard-webhooks:,github:pull_request,marion:,marion:",
    report.received.join(","),
  );
  report.status = "pass";
} catch (error) {
  report.status = "fail";
  report.reason = error instanceof Error ? error.message : String(error);
} finally {
  if (client) await Effect.runPromise(client.dispose());
  if (intruder) await Effect.runPromise(intruder.dispose());
  await relay.stop();
  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
}

process.stdout.write(`webhook relay E2E: ${report.status} (${report.checks.length} checks). Report: ${reportPath}\n`);
if (report.status !== "pass") {
  process.stderr.write(`${report.reason ?? "The E2E failed."}\n`);
  process.exit(1);
}
