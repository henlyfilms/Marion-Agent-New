import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { CuaDriverActionTap } from "./cua-driver-action-tap";
import { CuaDriverDaemonClient } from "./cua-driver-daemon-client";

interface FakeDriver {
  server: Server;
  sessions: string[];
  names: string[];
}

function fakeDriver(path: string): Promise<FakeDriver> {
  const driver: FakeDriver = { server: createServer(), sessions: [], names: [] };
  driver.server.on("connection", (socket) => {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const request = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (!isDynamicRecord(request)) continue;
        if (typeof request.session_id === "string") driver.sessions.push(request.session_id);
        if (typeof request.name === "string") driver.names.push(request.name);
        if (request.name === "stall") continue;
        socket.write(
          `${JSON.stringify({ ok: true, result: { structuredContent: { effect: "done", windows: [] } } })}\n`,
        );
      }
    });
  });
  return new Promise((resolve) => driver.server.listen(path, () => resolve(driver)));
}

describe("Computer Use driver client for a recorded task", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  });

  async function setup() {
    const directory = mkdtempSync(join(tmpdir(), "cua-teach-"));
    const upstream = join(directory, "d.sock");
    const tapPath = join(directory, "t.sock");
    const driver = await fakeDriver(upstream);
    const tap = new CuaDriverActionTap(() => 1_000);
    let toolCalls = 0;
    tap.onToolCall(() => {
      toolCalls += 1;
    });
    await Effect.runPromise(tap.listen({ upstream, tap: tapPath }));
    const teach = new CuaDriverDaemonClient(() => tap.address, { sessionId: "marion-teach", timeoutMs: 200 });
    const highlight = new CuaDriverDaemonClient(() => upstream);
    cleanups.push(async () => {
      await Effect.runPromise(teach.close());
      await Effect.runPromise(highlight.close());
      await Effect.runPromise(tap.close());
      await new Promise<void>((resolve) => driver.server.close(() => resolve()));
      rmSync(directory, { recursive: true, force: true });
    });
    return { driver, tap, teach, highlight, calls: () => toolCalls };
  }

  it("sends each action through the tap with its own session", async () => {
    const { driver, tap, teach, calls } = await setup();
    const answer = await Effect.runPromise(teach.call("press_key", { pid: 22, window_id: 202, key: "return" }));
    expect(answer).toMatchObject({ effect: "done" });
    expect(driver.sessions).toEqual(["marion-teach"]);
    expect(calls()).toBe(1);
    expect(tap.lastAction(60_000)).toMatchObject({ tool: "press_key", pid: 22, windowId: 202 });
  });

  it("fails a call that gets no answer, and leaves the highlight connection alone", async () => {
    const { teach, highlight } = await setup();
    await Effect.runPromise(highlight.listWindows());
    const stalled = await Effect.runPromise(Effect.flip(teach.call("stall", {})));
    expect(String(stalled.cause)).toContain("did not answer in time");
    expect(await Effect.runPromise(highlight.listWindows())).toMatchObject({ windows: [] });
  });
});
