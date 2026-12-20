import { createHmac } from "node:crypto";
import {
  decodeWebhookRelayServerMessage,
  normalizeWebhookRelayUrl,
  WEBHOOK_DELIVERY_BODY_BYTES_LIMIT,
  WEBHOOK_RELAY_CLOSE,
  WEBHOOK_RELAY_PROTOCOL_VERSION,
  type WebhookRelayDelivery,
} from "@marion/contracts/webhook-relay-protocol";
import { describe, expect, it } from "vitest";
import { type RelaySocket, WebhookRelayCore } from "../../relay/src/relay-core";
import { signGitHubWebhookBody, verifyGitHubWebhookSignature } from "./webhook-security";

const TOKEN = "relay-token-0123456789abcdef";
const SECRET = "github-secret-0123456789";
const ROUTE = "route-1";

class FakeSocket implements RelaySocket {
  readonly sent: string[] = [];
  closedWith: number | null = null;
  #waiters: Array<(text: string) => void> = [];

  send(text: string): void {
    this.sent.push(text);
    const waiters = this.#waiters;
    this.#waiters = [];
    for (const waiter of waiters) waiter(text);
  }

  close(code: number): void {
    this.closedWith = code;
  }

  next(): Promise<string> {
    return new Promise((resolve) => this.#waiters.push(resolve));
  }
}

function hello(token = TOKEN): string {
  return JSON.stringify({ type: "hello", version: WEBHOOK_RELAY_PROTOCOL_VERSION, token });
}

async function connectedHost(core: WebhookRelayCore, routeIds: string[] = [ROUTE]): Promise<FakeSocket> {
  const host = new FakeSocket();
  core.hostOpened(host);
  await core.hostMessage(host, hello());
  await core.hostMessage(host, JSON.stringify({ type: "routes", routeIds }));
  return host;
}

function webhookRequest(headers: Record<string, string>, body = '{"type":"order.paid"}', routeId = ROUTE): Request {
  return new Request(`https://relay.test/v1/webhooks/${routeId}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

const marionHeaders = {
  "x-marion-timestamp": "1700000000",
  "x-marion-delivery-id": "delivery-1",
  "x-marion-signature": `sha256=${"a".repeat(64)}`,
};

async function forwarded(core: WebhookRelayCore, host: FakeSocket, request: Request, status: number) {
  const forwardedText = host.next();
  const response = core.handleRequest(request, "203.0.113.1");
  const delivery = decodeWebhookRelayServerMessage(await forwardedText);
  if (delivery?.type !== "webhook-delivery") throw new Error("The relay did not forward a delivery.");
  await core.hostMessage(
    host,
    JSON.stringify({ type: "webhook-delivery-result", requestId: delivery.requestId, status }),
  );
  return { delivery, response: await response };
}

async function relayWithHost() {
  const core = new WebhookRelayCore({ token: TOKEN, now: () => 1_700_000_123_000 });
  const host = await connectedHost(core);
  return { core, host };
}

describe("GitHub webhook signatures", () => {
  const body = new TextEncoder().encode('{"action":"opened"}');
  const input = { timestamp: "1700000000", deliveryId: "72d3162e-cc78-11e3-81ab-4c9367dc0958", body };

  it("accepts the HMAC-SHA256 of the raw body", () => {
    expect(() => verifyGitHubWebhookSignature(SECRET, input, signGitHubWebhookBody(SECRET, body))).not.toThrow();
  });

  it("refuses a signature made with another secret", () => {
    const signature = `sha256=${createHmac("sha256", "another-secret-0123").update(body).digest("hex")}`;
    expect(() => verifyGitHubWebhookSignature(SECRET, input, signature)).toThrow();
  });

  it("refuses a signature over other bytes", () => {
    const signature = signGitHubWebhookBody(SECRET, new TextEncoder().encode('{"action":"closed"}'));
    expect(() => verifyGitHubWebhookSignature(SECRET, input, signature)).toThrow();
  });

  it("refuses a malformed signature or delivery id", () => {
    expect(() => verifyGitHubWebhookSignature(SECRET, input, "sha1=abc")).toThrow();
    expect(() =>
      verifyGitHubWebhookSignature(SECRET, { ...input, deliveryId: "-bad" }, signGitHubWebhookBody(SECRET, body)),
    ).toThrow();
  });
});

describe("webhook relay host connection", () => {
  it("bounds outstanding handshakes and frees slots on disconnect", async () => {
    const core = new WebhookRelayCore({ token: TOKEN });
    const waiting = Array.from({ length: 32 }, () => new FakeSocket());
    for (const socket of waiting) core.hostOpened(socket, "client");
    expect(core.hostAdmission("other")?.status).toBe(503);
    const overflow = new FakeSocket();
    core.hostOpened(overflow, "other");
    expect(overflow.closedWith).toBe(4013);
    await core.hostMessage(overflow, hello());
    expect(core.hostConnected()).toBe(false);
    for (const socket of waiting) core.hostClosed(socket);
    expect(core.hostAdmission("other")).toBeNull();
    const host = await connectedHost(core);
    core.hostClosed(host);
  });

  it("limits failed handshakes by peer and ignores authentication that finishes after close", async () => {
    let now = 100;
    const core = new WebhookRelayCore({ token: TOKEN, now: () => now });
    for (let i = 0; i < 5; i++) {
      const socket = new FakeSocket();
      core.hostOpened(socket, "client");
      await core.hostMessage(socket, hello("wrong-token-0123456789"));
      expect(socket.closedWith).toBe(WEBHOOK_RELAY_CLOSE.unauthorized);
    }
    expect(core.hostAdmission("client")?.status).toBe(429);
    expect(core.hostAdmission("other")).toBeNull();
    now += 60_000;
    expect(core.hostAdmission("client")).toBeNull();
    const gone = new FakeSocket();
    core.hostOpened(gone, "client");
    const checking = core.hostMessage(gone, hello());
    core.hostClosed(gone);
    await checking;
    expect(core.hostConnected()).toBe(false);
    expect(gone.sent).toEqual([]);
  });

  it("closes a host that sends a wrong token and never forwards to it", async () => {
    const core = new WebhookRelayCore({ token: TOKEN });
    const host = new FakeSocket();
    core.hostOpened(host);
    await core.hostMessage(host, hello("wrong-token-0123456789"));
    expect(host.closedWith).toBe(WEBHOOK_RELAY_CLOSE.unauthorized);
    expect(host.sent).toEqual([]);
    expect(core.hostConnected()).toBe(false);
    core.hostClosed(host);
  });

  it("closes a host that sends a message before hello", async () => {
    const core = new WebhookRelayCore({ token: TOKEN });
    const host = new FakeSocket();
    core.hostOpened(host);
    await core.hostMessage(host, JSON.stringify({ type: "routes", routeIds: [ROUTE] }));
    expect(host.closedWith).toBe(WEBHOOK_RELAY_CLOSE.invalidMessage);
    core.hostClosed(host);
  });

  it("replaces the old host when a new host authenticates", async () => {
    const { core, host } = await relayWithHost();
    const next = new FakeSocket();
    core.hostOpened(next);
    await core.hostMessage(next, hello());
    expect(host.closedWith).toBe(WEBHOOK_RELAY_CLOSE.replaced);
    expect(next.sent).toEqual([JSON.stringify({ type: "ready" })]);
    expect((await core.handleRequest(webhookRequest(marionHeaders), "203.0.113.1")).status).toBe(404);
    core.hostClosed(next);
  });

  it("refuses more than the route limit", async () => {
    const { core, host } = await relayWithHost();
    const routeIds = Array.from({ length: 65 }, (_, index) => `route-${index}`);
    await core.hostMessage(host, JSON.stringify({ type: "routes", routeIds }));
    expect(host.closedWith).toBe(WEBHOOK_RELAY_CLOSE.invalidMessage);
    expect(core.hostConnected()).toBe(false);
  });
});

describe("webhook relay requests", () => {
  it("forwards a Marion request and returns the host status", async () => {
    const { core, host } = await relayWithHost();
    const { delivery, response } = await forwarded(core, host, webhookRequest(marionHeaders), 202);
    expect(response.status).toBe(202);
    expect(delivery).toMatchObject({
      routeId: ROUTE,
      format: "marion",
      timestamp: "1700000000",
      deliveryId: "delivery-1",
      signature: marionHeaders["x-marion-signature"],
    });
    expect(atob(delivery.bodyBase64)).toBe('{"type":"order.paid"}');
    core.hostClosed(host);
  });

  it("forwards a Standard Webhooks request with svix headers", async () => {
    const { core, host } = await relayWithHost();
    const request = webhookRequest({
      "svix-id": "msg_1",
      "svix-timestamp": "1700000000",
      "svix-signature": "v1,c2lnbmF0dXJl",
    });
    const { delivery } = await forwarded(core, host, request, 202);
    expect(delivery.format).toBe("standard-webhooks");
    core.hostClosed(host);
  });

  it("forwards a GitHub request with the event and the receipt time", async () => {
    const { core, host } = await relayWithHost();
    const request = webhookRequest({
      "x-github-event": "pull_request",
      "x-github-delivery": "72d3162e-cc78-11e3-81ab-4c9367dc0958",
      "x-hub-signature-256": `sha256=${"b".repeat(64)}`,
    });
    const { delivery, response } = await forwarded(core, host, request, 202);
    const expected: Partial<WebhookRelayDelivery> = {
      format: "github",
      event: "pull_request",
      timestamp: "1700000123",
    };
    expect(delivery).toMatchObject(expected);
    expect(response.status).toBe(202);
    core.hostClosed(host);
  });

  it("answers without forwarding when the request is not acceptable", async () => {
    const { core, host } = await relayWithHost();
    const address = "203.0.113.2";
    expect((await core.handleRequest(webhookRequest(marionHeaders, "{}", "unknown"), address)).status).toBe(404);
    expect((await core.handleRequest(webhookRequest({}), address)).status).toBe(401);
    expect(
      (await core.handleRequest(webhookRequest({ ...marionHeaders, "x-marion-delivery-id": "-bad" }), address)).status,
    ).toBe(401);
    expect((await core.handleRequest(webhookRequest({ "x-github-event": "Bad Event" }), address)).status).toBe(400);
    const large = "x".repeat(WEBHOOK_DELIVERY_BODY_BYTES_LIMIT + 1);
    expect((await core.handleRequest(webhookRequest(marionHeaders, large), address)).status).toBe(413);
    const text = new Request(`https://relay.test/v1/webhooks/${ROUTE}`, {
      method: "POST",
      headers: { "content-type": "text/plain", ...marionHeaders },
      body: "{}",
    });
    expect((await core.handleRequest(text, address)).status).toBe(415);
    expect((await core.handleRequest(new Request(`https://relay.test/v1/webhooks/${ROUTE}`), address)).status).toBe(
      405,
    );
    expect((await core.handleRequest(webhookRequest(marionHeaders, "{}", "bad route!"), address)).status).toBe(404);
    expect(host.sent).toEqual([JSON.stringify({ type: "ready" })]);
    core.hostClosed(host);
  });

  it("answers 503 with no host and when the host does not answer", async () => {
    const core = new WebhookRelayCore({ token: TOKEN, answerTimeoutMs: 1 });
    expect((await core.handleRequest(webhookRequest(marionHeaders), "203.0.113.3")).status).toBe(503);
    const host = await connectedHost(core);
    expect((await core.handleRequest(webhookRequest(marionHeaders), "203.0.113.3")).status).toBe(503);
    core.hostClosed(host);
  });

  it("answers 503 to a waiting request when the host disconnects", async () => {
    const { core, host } = await relayWithHost();
    const sent = host.next();
    const response = core.handleRequest(webhookRequest(marionHeaders), "203.0.113.4");
    await sent;
    core.hostClosed(host);
    expect((await response).status).toBe(503);
  });

  it("keeps recent request windows and evicts the least recently used at capacity", async () => {
    const core = new WebhookRelayCore({ token: TOKEN, now: () => 100, rateLimit: { requests: 1, windowMs: 60_000 } });
    const request = webhookRequest({ "content-type": "text/plain" });
    for (let id = 0; id < 10_000; id++) await core.handleRequest(request, String(id));
    expect((await core.handleRequest(request, "0")).status).toBe(429);
    expect((await core.handleRequest(request, "extra")).status).toBe(415);
    expect((await core.handleRequest(request, "0")).status).toBe(429);
    expect((await core.handleRequest(request, "1")).status).toBe(415);
  });

  it("caps pending deliveries across addresses and releases capacity on disconnect", async () => {
    const { core, host } = await relayWithHost();
    const jobs = Array.from({ length: 128 }, (_, index) =>
      core.handleRequest(webhookRequest(marionHeaders), String(index)),
    );
    await expect.poll(() => host.sent.length).toBe(129);
    const busy = await core.handleRequest(webhookRequest(marionHeaders), "other");
    expect(busy.status).toBe(503);
    expect(busy.headers.get("retry-after")).toBe("3");
    expect(host.sent.length).toBe(129);
    core.hostClosed(host);
    expect((await Promise.all(jobs)).every((reply) => reply.status === 503)).toBe(true);
    const replacement = await connectedHost(core);
    expect((await forwarded(core, replacement, webhookRequest(marionHeaders), 202)).response.status).toBe(202);
    core.hostClosed(replacement);
  });

  it("limits requests from one address", async () => {
    const core = new WebhookRelayCore({ token: TOKEN, rateLimit: { requests: 2, windowMs: 60_000 } });
    const statuses: number[] = [];
    for (let index = 0; index < 3; index += 1)
      statuses.push((await core.handleRequest(webhookRequest(marionHeaders), "203.0.113.5")).status);
    expect(statuses).toEqual([503, 503, 429]);
    expect((await core.handleRequest(webhookRequest(marionHeaders), "203.0.113.6")).status).toBe(503);
  });
});

describe("webhook relay addresses", () => {
  it("accepts https and wss, and http only for the local computer", () => {
    expect(normalizeWebhookRelayUrl("https://relay.example.workers.dev/")).toBe("https://relay.example.workers.dev");
    expect(normalizeWebhookRelayUrl("wss://relay.example.com/base/")).toBe("https://relay.example.com/base");
    expect(normalizeWebhookRelayUrl("http://localhost:8787")).toBe("http://localhost:8787");
    expect(normalizeWebhookRelayUrl("http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    expect(normalizeWebhookRelayUrl("http://relay.example.com")).toBeNull();
    expect(normalizeWebhookRelayUrl("https://user:pass@relay.example.com")).toBeNull();
    expect(normalizeWebhookRelayUrl("https://relay.example.com/?token=1")).toBeNull();
    expect(normalizeWebhookRelayUrl("ftp://relay.example.com")).toBeNull();
  });
});
