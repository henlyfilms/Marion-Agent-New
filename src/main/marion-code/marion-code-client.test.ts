import { once } from "node:events";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { Deferred, Effect, Schema } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer } from "ws";
import { rawDataText } from "../ws-raw-data";
import { BuilderProviderInstances } from "./builder-provider-instances";
import { BuilderThreadRuns } from "./builder-thread-runs";
import { MarionCodeClient, marionCodeHostOptions } from "./marion-code-client";
import type { MarionCodeConnection } from "./marion-code-service";

const resources: Array<() => void> = [];
afterEach(() => {
  for (const stop of resources.splice(0).reverse()) stop();
});

async function server() {
  const ws = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  resources.push(() => {
    for (const client of ws.clients) client.terminate();
    ws.close();
  });
  await once(ws, "listening");
  const address = ws.address();
  if (!address || typeof address === "string") throw new Error("Missing test server port");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const tokens: Array<string | undefined> = [];
  const requests: Array<{ tag: string; payload: unknown }> = [];
  const control = { disconnect: false, status: "running", sendBatch: false };
  ws.on("connection", (socket, req) => {
    tokens.push(req.headers.authorization);
    socket.on("message", (data) => {
      const frame = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown))(rawDataText(data));
      if (!isDynamicRecord(frame) || frame._tag !== "Request" || typeof frame.tag !== "string") return;
      const { tag, payload, id } = frame;
      requests.push({ tag, payload });
      if (control.disconnect) {
        control.disconnect = false;
        socket.terminate();
        return;
      }
      if (tag === "orchestration.subscribeThread") {
        if (control.sendBatch) {
          const values = [1, 2].map((sequence) => ({ kind: "event", sequence, event: { type: "run.updated" } }));
          socket.send(JSON.stringify({ _tag: "Chunk", requestId: id, values }));
        }
        return;
      }
      const value =
        tag === "orchestration.getThreadLinkMetadata"
          ? { active: { title: "Test", projectId: null } }
          : { runs: [{ status: control.status }] };
      socket.send(JSON.stringify({ _tag: "Exit", requestId: id, exit: { _tag: "Success", value } }));
    });
  });
  return { baseUrl, tokens, requests, control };
}

describe("Builder host options", () => {
  it("reapplies saved or removed provider settings after restart", async () => {
    const writer = {
      upsertProviderInstance: vi.fn(() => Effect.void),
      removeProviderInstance: vi.fn(() => Effect.void),
    };
    const instances = new BuilderProviderInstances(writer, (agentId) => ({
      accountId: agentId,
      environment: Object.fromEntries(agentId === "active" ? [["TEST", "value"]] : []),
    }));
    for (let index = 0; index < 3; index++) {
      if (index === 2) instances.reset();
      for (const agent of ["active", "removed"]) await Effect.runPromise(instances.instanceFor(agent, "codex"));
    }
    expect(writer.upsertProviderInstance).toHaveBeenCalledTimes(2);
    expect(writer.removeProviderInstance).toHaveBeenCalledTimes(2);
  });

  it("keeps distinct valid server keys through reserved names, truncation and collisions", () => {
    const long = "a".repeat(48);
    const names = [
      "Owner Tools",
      "owner-tools-1",
      "marion-code",
      "marion-code-direct",
      "",
      "99",
      long,
      `${long}z`,
      "owner-tools-1-2",
      "___",
    ];
    const servers = Object.fromEntries(
      names.map((name) => [name, { type: "stdio" as const, command: name, args: [], env: {} }]),
    );
    const result = marionCodeHostOptions(servers, [])?.mcpServers ?? {};
    expect(Object.keys(result)).toHaveLength(names.length);
    expect(Object.keys(result)).toContain("owner-tools-1");
    expect(Object.keys(result)).toContain(long);
    for (const name of Object.keys(result)) {
      expect(name).toMatch(/^[a-z][a-z0-9_-]{0,47}$/);
      expect(["marion-code", "marion-code-direct"]).not.toContain(name);
    }
  });
});

describe("Marion Code connections", () => {
  it("keeps a newer socket when a delayed connection resolves across a restart", async () => {
    const { baseUrl, tokens } = await server();
    const original = { baseUrl, token: "old", generation: 1 };
    const current = { baseUrl, token: "new", generation: 2 };
    const slow = Effect.runSync(Deferred.make<MarionCodeConnection>());
    const started = Effect.runSync(Deferred.make<void>());
    let calls = 0;
    const client = new MarionCodeClient({
      connect: () => {
        calls++;
        if (calls === 1) return Effect.succeed(original);
        if (calls === 2) return Deferred.succeed(started, undefined).pipe(Effect.andThen(Deferred.await(slow)));
        return Effect.succeed(current);
      },
    });
    resources.push(() => client.dispose());
    const call = () => Effect.runPromise(client.setDefaultRuntimeMode("auto"));
    await call();
    const stale = call();
    await Effect.runPromise(Deferred.await(started));
    await Promise.all(Array.from({ length: 8 }, call));
    await Effect.runPromise(Deferred.succeed(slow, original));
    await stale;
    await call();
    expect(tokens).toEqual(["Bearer old", "Bearer new"]);
  });

  it("stops delivering the current batch when its listener closes the subscription", async () => {
    const { baseUrl, control } = await server();
    control.sendBatch = true;
    const client = new MarionCodeClient({ connect: () => Effect.succeed({ baseUrl, token: "test" }) });
    resources.push(() => client.dispose());
    const items: string[] = [];
    await new Promise<void>((resolve) => {
      const watch = client.subscribeThread("active", {
        item: (item) => {
          items.push(item.kind);
          watch.close();
          resolve();
        },
      });
    });
    expect(items).toEqual(["event"]);
  });

  it("releases the retry timer when a disconnected thread is closed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const client = new MarionCodeClient({ connect: () => Effect.succeed(null), reconnectDelaysMs: [10_000] });
    try {
      const connection = vi.fn();
      const watch = client.subscribeThread("active", { item: vi.fn(), connection });
      await vi.waitFor(() => expect(connection).toHaveBeenCalledWith("lost", expect.any(String)));
      expect(vi.getTimerCount()).toBe(1);
      watch.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      client.dispose();
      vi.useRealTimers();
    }
  });

  it("uses metadata and run states, and only asks for bounded background snapshots", async () => {
    const { baseUrl, control, requests } = await server();
    const client = new MarionCodeClient({ connect: () => Effect.succeed({ baseUrl, token: "test" }) });
    resources.push(() => client.dispose());
    const runner = new BuilderThreadRuns(client);
    expect(await Effect.runPromise(client.threadExists("active"))).toBe(true);
    expect(await Effect.runPromise(client.threadExists("absent"))).toBe(false);
    expect(await Effect.runPromise(runner.idle("active"))).toBe(false);
    control.status = "completed";
    expect(await Effect.runPromise(runner.idle("active"))).toBe(true);
    const watch = runner.watch("active", 0, vi.fn());
    await vi.waitFor(() => expect(requests).toHaveLength(5));
    expect(requests[0]).toEqual({ tag: "orchestration.getThreadLinkMetadata", payload: { threadIds: ["active"] } });
    expect(requests[2]).toEqual({
      tag: "orchestration.getThreadProjection",
      payload: { threadId: "active", fields: ["runs"] },
    });
    expect(requests[4]).toMatchObject({
      tag: "orchestration.subscribeThread",
      payload: { acceptTextDeltas: true, acceptBoundedSnapshot: true, acceptCompactItemBodies: true },
    });
    watch.close();
  });

  it("retries lost provider upserts and removals", async () => {
    const { baseUrl, control, requests } = await server();
    const client = new MarionCodeClient({ connect: () => Effect.succeed({ baseUrl, token: "test" }) });
    resources.push(() => client.dispose());
    control.disconnect = true;
    await Effect.runPromise(
      client.upsertProviderInstance("test", { driver: "codex", enabled: true, displayName: "Test", environment: [] }),
    );
    control.disconnect = true;
    await Effect.runPromise(client.removeProviderInstance("test"));
    expect(requests).toHaveLength(4);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[3]).toEqual(requests[2]);
  });
});
