import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { TaskTeachApproval, TaskTeachStep } from "@marion/contracts/ipc";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import {
  type CuaCall,
  cuaMacTeachPort,
  MacTeachAccessMissing,
  type MacTeachPort,
  type MacTeachProcess,
  macTeachMonitor,
  macTeachObservedFrom,
  teachMacDriver,
} from "./teach-mac-monitor";
import { taskTeachMacroRunner } from "./teach-macro-runner";
import type { TaskTeachObserved } from "./teach-recorder";
import { TaskTeachRecorder } from "./teach-recorder";
import { replayTaskTeach } from "./teach-replay";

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
  return { process, events, stdout, write: (line: string) => stdout.write(`${line}\n`), killed: () => killed };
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
  it("reports an asynchronous helper launch error", async () => {
    const helper = fakeHelper();
    const source = macTeachMonitor({
      helperPath: () => "/fake",
      trusted: () => true,
      missingAccess: vi.fn(),
      spawn: () => helper.process,
    });
    const failed = Effect.runPromise(Effect.flip(source.start("agent", vi.fn())));
    helper.events.emit("error", new Error("launch refused"));
    expect((await failed).message).toBe("launch refused");
  });

  it("skips an oversized partial line and resumes with the next valid event", async () => {
    const helper = fakeHelper();
    const emit = vi.fn();
    const source = macTeachMonitor({
      helperPath: () => "/fake",
      trusted: () => true,
      missingAccess: vi.fn(),
      spawn: () => helper.process,
    });
    const started = Effect.runPromise(source.start("agent", emit));
    helper.write('{"type":"ready"}');
    const stop = await started;
    helper.stdout.write("x".repeat(90_000));
    helper.write('{"type":"app","app":"Discard"}');
    helper.write('{"type":"app","app":"Notes"}');
    expect(emit.mock.calls).toEqual([
      [{ kind: "gap", surface: "mac", reason: "hidden" }],
      [{ kind: "app", surface: "mac", app: "Notes" }],
    ]);
    stop();
  });

  it("escalates once when a helper ignores termination", async () => {
    vi.useFakeTimers();
    try {
      const helper = fakeHelper();
      const kill = vi.fn(() => true);
      const source = macTeachMonitor({
        helperPath: () => "/fake",
        trusted: () => true,
        missingAccess: vi.fn(),
        spawn: () => ({ ...helper.process, kill }),
      });
      const started = Effect.runPromise(source.start("agent", vi.fn()));
      helper.write('{"type":"ready"}');
      const stop = await started;
      stop();
      stop();
      expect(kill.mock.calls).toEqual([["SIGTERM"]]);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(kill.mock.calls).toEqual([["SIGTERM"], ["SIGKILL"]]);
    } finally {
      vi.useRealTimers();
    }
  });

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

interface FakeWindow {
  pid: number;
  window_id: number;
  app_name?: string;
  title: string;
}

interface FakeElement {
  label: string;
  role: string;
  value?: string;
}

function fakeCua(
  windows: FakeWindow[],
  elements: FakeElement[] = [{ label: "Archive", role: "AXButton" }],
  stalls: ReadonlySet<string> = new Set(),
) {
  const actions: Array<{ name: string; args: DynamicRecord }> = [];
  const call: CuaCall = (name, args) => {
    if (name === "list_windows") return Effect.succeed({ windows });
    if (name === "get_window_state")
      return Effect.succeed({
        elements: elements.map((element, index) => ({ ...element, element_token: `s0000000${index}:${index}` })),
      });
    actions.push({ name, args });
    if (stalls.has(name)) return Effect.fail(new Error("The Computer Use driver did not answer in time."));
    return Effect.succeed({ effect: "done" });
  };
  return { port: cuaMacTeachPort(call), actions };
}

const MAIL: FakeWindow = { pid: 11, window_id: 101, app_name: "Mail", title: "Inbox" };
const NOTES: FakeWindow = { pid: 22, window_id: 202, app_name: "Notes", title: "Notes" };

function replayMac(
  steps: TaskTeachStep[],
  port: MacTeachPort,
  options: {
    from?: number;
    approved?: ReadonlyMap<string, ReadonlySet<TaskTeachApproval>>;
    askAgent?: () => Effect.Effect<boolean>;
  } = {},
) {
  return Effect.runPromise(
    replayTaskTeach(
      steps,
      [{ name: "title", label: "Title", type: "text" }],
      { title: "Shopping" },
      {
        driver: () => teachMacDriver(port, steps),
        askAgent: options.askAgent ?? (() => Effect.succeed(false)),
        progress: () => undefined,
        ...(options.approved ? { approved: options.approved } : {}),
      },
      { from: options.from ?? 0, to: steps.length },
    ),
  );
}

describe("Mac replay", () => {
  const archive: TaskTeachStep = {
    id: "m1",
    surface: "mac",
    kind: "click",
    target: { role: "AXButton", name: "Archive", app: "Mail", window: "Inbox" },
  };
  const notesSteps: TaskTeachStep[] = [
    { id: "n1", surface: "mac", kind: "app", app: "Notes" },
    {
      id: "n2",
      surface: "mac",
      kind: "click",
      target: { role: "AXButton", name: "New note", app: "Notes", window: "Notes" },
    },
    { id: "n3", surface: "mac", kind: "key", key: "Enter", approval: "unnamed" },
  ];
  const enterApproved = new Map([["n3", new Set<TaskTeachApproval>(["unnamed"])]]);

  it("presses the same control through the driver", async () => {
    const { port, actions } = fakeCua([MAIL, NOTES]);
    const result = await replayMac([archive], port);
    expect(result.ok).toBe(true);
    expect(actions).toEqual([{ name: "click", args: { pid: 11, element_token: "s00000000:0" } }]);
  });

  it("never presses a control with another name and asks the agent", async () => {
    const { port, actions } = fakeCua([MAIL], [{ label: "Delete", role: "AXButton" }]);
    let asked = 0;
    await replayMac([archive], port, { askAgent: () => Effect.sync(() => ++asked > 0) });
    expect(actions).toEqual([]);
    expect(asked).toBe(1);
  });

  it("sends an Enter after an approval to the recorded app, with two apps open", async () => {
    const { port, actions } = fakeCua([MAIL, NOTES]);
    const result = await replayMac(notesSteps, port, { from: 2, approved: enterApproved });
    expect(result.ok).toBe(true);
    expect(actions).toEqual([{ name: "press_key", args: { pid: 22, window_id: 202, key: "return" } }]);
  });

  it("finds the app of a macro that is split over nodes", async () => {
    const { port, actions } = fakeCua([MAIL, NOTES]);
    const split: TaskTeachStep[] = [
      { id: "p1", surface: "mac", kind: "app", app: "Notes", window: "Notes" },
      { id: "p2", surface: "mac", kind: "key", key: "Meta+s" },
      { id: "p3", surface: "mac", kind: "scroll", deltaX: 0, deltaY: 3 },
    ];
    const result = await replayMac(split, port, { from: 1 });
    expect(result.ok).toBe(true);
    expect(actions.map((action) => [action.name, action.args.pid, action.args.window_id])).toEqual([
      ["hotkey", 22, 202],
      ["scroll", 22, 202],
    ]);
  });

  it("presses nothing when no app is known for a key", async () => {
    const { port, actions } = fakeCua([{ pid: 33, window_id: 303, title: "" }, MAIL, NOTES]);
    let asked = 0;
    const result = await replayMac(
      [{ id: "k1", surface: "mac", kind: "key", key: "Enter", approval: "unnamed" }],
      port,
      {
        approved: new Map([["k1", new Set<TaskTeachApproval>(["unnamed"])]]),
        askAgent: () => Effect.sync(() => ++asked > 0),
      },
    );
    expect(result.ok).toBe(false);
    expect(actions).toEqual([]);
    expect(asked).toBe(0);
  });

  it("trusts only the app name of each window, and asks the agent when the window is not clear", async () => {
    const unnamed = fakeCua([{ pid: 33, window_id: 303, title: "Notes" }, MAIL]);
    expect(await replayMac(notesSteps, unnamed.port, { from: 2, approved: enterApproved })).toMatchObject({
      ok: false,
    });
    expect(unnamed.actions).toEqual([]);
    const twice = fakeCua([NOTES, { ...NOTES, window_id: 203 }]);
    let asked = 0;
    await replayMac(notesSteps, twice.port, {
      from: 2,
      approved: enterApproved,
      askAgent: () => Effect.sync(() => ++asked > 0),
    });
    expect(twice.actions).toEqual([]);
    expect(asked).toBe(1);
    const other = fakeCua([NOTES, { ...NOTES, window_id: 204, title: "Recipes" }]);
    await replayMac(notesSteps, other.port, { from: 2, approved: enterApproved });
    expect(other.actions).toEqual([{ name: "press_key", args: { pid: 22, window_id: 202, key: "return" } }]);
  });

  it("never repeats a press that timed out", async () => {
    const { port, actions } = fakeCua([MAIL], undefined, new Set(["click"]));
    let asked = 0;
    const result = await replayMac([archive], port, { askAgent: () => Effect.sync(() => ++asked > 0) });
    expect(result).toMatchObject({ ok: false, failedStep: "m1" });
    expect(actions.map((action) => action.name)).toEqual(["click"]);
    expect(asked).toBe(0);
  });

  it("types only into an empty field, and gives a field with text to the agent", async () => {
    const typeStep: TaskTeachStep = {
      id: "t1",
      surface: "mac",
      kind: "type",
      target: { role: "AXTextField", name: "Title", app: "Notes", window: "Notes" },
      parameter: "title",
    };
    const empty = fakeCua([NOTES], [{ label: "Title", role: "AXTextField", value: "" }]);
    expect(await replayMac([typeStep], empty.port)).toMatchObject({ ok: true });
    expect(empty.actions).toEqual([
      { name: "type_text", args: { pid: 22, element_token: "s00000000:0", text: "Shopping" } },
    ]);
    const filled = fakeCua([NOTES], [{ label: "Title", role: "AXTextField", value: "Old" }]);
    let asked = 0;
    await replayMac([typeStep], filled.port, { askAgent: () => Effect.sync(() => ++asked > 0) });
    expect(filled.actions).toEqual([]);
    expect(asked).toBe(1);
    const unknown = fakeCua([NOTES], [{ label: "Title", role: "AXTextField" }]);
    await replayMac([typeStep], unknown.port, { askAgent: () => Effect.sync(() => ++asked > 0) });
    expect(unknown.actions).toEqual([]);
    expect(asked).toBe(2);
  });

  it("asks the owner before a live delete control", async () => {
    const { port, actions } = fakeCua([MAIL], [{ label: "Delete draft", role: "AXButton" }]);
    const deleting: TaskTeachStep = { ...archive, target: { ...archive.target, name: "Delete draft" } };
    const result = await replayMac([deleting], port);
    expect(result.ask?.approvals).toEqual(["deletion"]);
    expect(actions).toEqual([]);
  });

  it("refuses Mac steps when Computer Use is off for the agent", async () => {
    let asked = 0;
    const runner = taskTeachMacroRunner({
      browser: () => null,
      computer: () => null,
      mac: (agentId) => (agentId === "agent-off" ? "off" : fakeCua([MAIL]).port),
      progress: () => undefined,
    });
    const outcome = await Effect.runPromise(
      runner({
        workflowId: "w1",
        runId: "r1",
        stepId: "s1",
        agentId: "agent-off",
        macro: { steps: [archive], parameters: [] },
        from: 0,
        to: 1,
        values: {},
        approved: new Map(),
        askAgent: () => Effect.sync(() => ++asked > 0),
      }),
    );
    expect(outcome).toMatchObject({ ok: false, failedStep: "m1", ask: null });
    expect(outcome.error).toContain("Computer Use is off");
    expect(asked).toBe(0);
  });
});
