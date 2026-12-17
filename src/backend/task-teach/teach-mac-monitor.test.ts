import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { TaskTeachStep } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  MacTeachAccessMissing,
  type MacTeachPort,
  type MacTeachProcess,
  macTeachMonitor,
  macTeachObservedFrom,
  teachMacDriver,
} from "./teach-mac-monitor";
import type { TaskTeachObserved } from "./teach-recorder";
import { TaskTeachRecorder } from "./teach-recorder";
import { replayTaskTeach } from "./teach-replay";
import type { TaskTeachLive } from "./teach-safety";

const CANARY = "CANARY-mac-71c0";

function fakeHelper() {
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  const events = new EventEmitter();
  let killed = false;
  const process: MacTeachProcess = {
    stdout,
    stdin,
    kill: () => {
      killed = true;
      events.emit("exit");
      return true;
    },
    once: (event, listener) => events.once(event, listener),
  };
  return { process, write: (line: string) => stdout.write(`${line}\n`), killed: () => killed };
}

describe("Mac recording helper lines", () => {
  it("reads clicks, keys, app switches and typing without any typed text", () => {
    expect(
      macTeachObservedFrom(
        '{"type":"click","app":"Notes","window":"List","role":"AXButton","name":"New note","frame":[1,2,3,4]}',
      ),
    ).toEqual({
      kind: "click",
      surface: "mac",
      target: { role: "AXButton", name: "New note", app: "Notes", window: "List" },
      field: false,
    });
    expect(macTeachObservedFrom('{"type":"typed","secure":true,"app":"Bank","label":"Password"}')).toEqual({
      kind: "type",
      surface: "mac",
      target: { app: "Bank" },
      field: { inputType: "password" },
    });
    expect(macTeachObservedFrom('{"type":"key","key":"Meta+s"}')).toMatchObject({ kind: "key", key: "Meta+s" });
    expect(macTeachObservedFrom('{"type":"app","app":"Mail"}')).toEqual({ kind: "app", surface: "mac", app: "Mail" });
    expect(macTeachObservedFrom('{"type":"hidden"}')).toEqual({ kind: "gap", surface: "mac", reason: "hidden" });
    expect(macTeachObservedFrom("not json")).toBeNull();
  });
});

describe("Mac recording helper process", () => {
  it("starts only after ready, records through the recorder and stops the helper", async () => {
    const helper = fakeHelper();
    const seen: TaskTeachObserved[] = [];
    const source = macTeachMonitor({
      helperPath: () => "/fake/marion-teach-monitor",
      trusted: () => true,
      missingAccess: () => undefined,
      spawn: () => helper.process,
    });
    const started = Effect.runPromise(source.start("agent-1", (observed) => seen.push(observed)));
    helper.write('{"type":"ready"}');
    const stop = await started;
    const recorder = new TaskTeachRecorder();
    recorder.start("mac", "agent-1");
    for (const line of [
      '{"type":"app","app":"Notes"}',
      '{"type":"click","app":"Notes","window":"List","role":"AXTextField","name":"Title","field":true}',
      '{"type":"typed","app":"Notes","window":"List","role":"AXTextField","label":"Title","secure":false}',
      '{"type":"typed","secure":true,"app":"Notes"}',
      '{"type":"key","key":"Meta+s"}',
      '{"type":"click","app":"Notes","window":"List","role":"AXButton","name":"Delete note"}',
      '{"type":"hidden"}',
    ])
      helper.write(line);
    await vi.waitFor(() => expect(seen).toHaveLength(7));
    for (const observed of seen) recorder.record(observed);
    const draft = recorder.stop(true);
    expect(draft?.steps.map((step) => step.kind)).toEqual(["app", "type", "type", "key", "click", "gap"]);
    expect(draft?.steps[4]).toMatchObject({ approval: "deletion" });
    expect(draft?.parameters.map((parameter) => parameter.type)).toEqual(["text", "secret"]);
    expect(JSON.stringify(draft)).not.toContain(CANARY);
    stop();
    expect(helper.killed()).toBe(true);
  });

  it("does not start without Accessibility access and shows the permission help", async () => {
    let help = 0;
    let spawned = 0;
    const source = macTeachMonitor({
      helperPath: () => "/fake/marion-teach-monitor",
      trusted: () => false,
      missingAccess: () => {
        help += 1;
      },
      spawn: () => {
        spawned += 1;
        return fakeHelper().process;
      },
    });
    const error = await Effect.runPromise(Effect.flip(source.start("agent-1", () => undefined)));
    expect(error).toBeInstanceOf(MacTeachAccessMissing);
    expect(help).toBe(1);
    expect(spawned).toBe(0);
  });
});

function fakePort(live: TaskTeachLive | null) {
  const pressed: string[] = [];
  const port: MacTeachPort = {
    find: () => Effect.succeed(live ? { live, handle: "s1:4" } : null),
    press: (handle) => Effect.sync(() => pressed.push(handle) > 0),
    type: (handle) => Effect.sync(() => pressed.push(`type:${handle}`) > 0),
    key: (_app, key) => Effect.sync(() => pressed.push(`key:${key}`) > 0),
    scroll: () => Effect.succeed(true),
    activate: () => Effect.succeed(true),
  };
  return { port, pressed };
}

describe("Mac replay", () => {
  const archive: TaskTeachStep = {
    id: "m1",
    surface: "mac",
    kind: "click",
    target: { role: "AXButton", name: "Archive", app: "Mail", window: "Inbox" },
  };

  it("presses the same control through the driver", async () => {
    const { port, pressed } = fakePort({ role: "AXButton", name: "Archive", app: "Mail", window: "Inbox" });
    const result = await Effect.runPromise(
      replayTaskTeach(
        [archive],
        [],
        {},
        {
          driver: () => teachMacDriver(port),
          askAgent: () => Effect.succeed(false),
          progress: () => undefined,
        },
      ),
    );
    expect(result.ok).toBe(true);
    expect(pressed).toEqual(["s1:4"]);
  });

  it("never presses a control with another name and asks the agent", async () => {
    const { port, pressed } = fakePort({ role: "AXButton", name: "Delete", app: "Mail", window: "Inbox" });
    let asked = 0;
    await Effect.runPromise(
      replayTaskTeach(
        [archive],
        [],
        {},
        {
          driver: () => teachMacDriver(port),
          askAgent: () => Effect.sync(() => ++asked > 0),
          progress: () => undefined,
        },
      ),
    );
    expect(pressed).toEqual([]);
    expect(asked).toBe(1);
  });

  it("asks the owner before a live delete control", async () => {
    const { port, pressed } = fakePort({ role: "AXButton", name: "Archive", text: "Delete all", app: "Mail" });
    const result = await Effect.runPromise(
      replayTaskTeach(
        [archive],
        [],
        {},
        {
          driver: () => teachMacDriver(port),
          askAgent: () => Effect.succeed(true),
          progress: () => undefined,
        },
      ),
    );
    expect(result.ask?.approvals).toEqual(["deletion"]);
    expect(pressed).toEqual([]);
  });
});
