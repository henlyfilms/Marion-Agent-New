import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { CodexAppServerClient } from "./app-server-client";
import type { AppServerNotification } from "./protocol";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawn,
}));

afterEach(() => {
  vi.useRealTimers();
  spawn.mockReset();
});

it.each(["silent", "reply", "completed"])(
  "waits for a stalled interrupt and settles exactly once with a %s provider",
  async (scenario) => {
    vi.useFakeTimers();
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null,
    });
    spawn.mockReturnValue(child);
    const client = new CodexAppServerClient("fake-codex");
    const notifications: AppServerNotification[] = [];
    client.on("notification", (event) => notifications.push(event));
    client.start();
    const turn = (method: string, status: string) =>
      child.stdout.write(
        `${JSON.stringify({
          method,
          params: { threadId: "test", turn: { id: "turn", status } },
        })}\n`,
      );
    const finished = () => notifications.filter((event) => event.method === "turn/completed");
    turn("turn/started", "inProgress");
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    expect(child.stdin.read()?.toString()).toContain("turn/interrupt");
    expect(finished()).toHaveLength(0);
    if (scenario !== "silent") child.stdout.write('{"id":1,"result":{}}\n');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(finished()).toHaveLength(0);
    if (scenario === "completed") turn("turn/completed", "interrupted");
    await vi.advanceTimersByTimeAsync(7_000);
    expect(finished()).toHaveLength(1);
    expect(finished()[0]?.params).toMatchObject({
      turn: { status: scenario === "completed" ? "interrupted" : "failed" },
    });
    if (scenario !== "completed") turn("turn/completed", "interrupted");
    expect(finished()).toHaveLength(1);
    child.emit("exit", 0, null);
  },
);
