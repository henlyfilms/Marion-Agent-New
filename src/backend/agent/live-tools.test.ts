import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  type AgentEvent,
  LIVE_TOOL_COMMAND_LIMIT,
  LIVE_TOOL_ID_LIMIT,
  LIVE_TOOL_OUTPUT_LIMIT,
} from "@marion/contracts/ipc";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThreadItem } from "../protocol";
import { LiveTools } from "./live-tools";

type TurnProgressEvent = Extract<AgentEvent, { type: "turn-progress" }>;

const AGENT = "agent-1";
const THREAD = "thread-1";
const TURN = "turn-1";

let clock: number;
let events: TurnProgressEvent[];
let runningTurns: Set<string>;
let tools: LiveTools;

beforeEach(() => {
  vi.useFakeTimers();
  clock = 1_000_000;
  events = [];
  runningTurns = new Set([TURN]);
  tools = new LiveTools({
    redact: (text) => text.replaceAll("SECRET", "[redacted]"),
    emit: (event) => events.push(event),
    running: (turnId) => runningTurns.has(turnId),
    now: () => clock,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

function shell(overrides: Partial<ThreadItem> = {}): ThreadItem {
  return { type: "commandExecution", id: "tool-1", command: "ls -la", ...overrides };
}

function begin(item: ThreadItem = shell(), turnId = TURN): void {
  tools.observeItem(AGENT, THREAD, turnId, item, false);
}

function view(turnId = TURN) {
  return tools.progress(AGENT, THREAD, turnId, "Working.", null);
}

it("shows nothing for an item that is not a tool or has no id", () => {
  begin({ type: "agentMessage", id: "message-1", text: "Hi." });
  begin(shell({ id: undefined }));
  begin(shell({ id: "" }));
  expect(view()).toBeUndefined();
});

it("shows a running tool with its command, start time and no output", () => {
  begin();
  expect(view()).toEqual({
    id: "tool-1",
    startedAt: new Date(clock).toISOString(),
    command: "ls -la",
    output: "",
    status: "running",
  });
});

it("keeps the start time when the same tool is updated later", () => {
  begin();
  const startedAt = new Date(clock).toISOString();
  clock += 5000;
  tools.observeItem(AGENT, THREAD, TURN, shell({ aggregatedOutput: "done\n" }), true);
  expect(view()).toMatchObject({ startedAt, status: "done", output: "done" });
});

it("marks a completed tool as failed for a failed status or a non-zero exit code", () => {
  tools.observeItem(AGENT, THREAD, TURN, shell({ status: "failed" }), true);
  expect(view()?.status).toBe("failed");
  tools.observeItem(AGENT, THREAD, TURN, shell({ id: "tool-2", exitCode: 1 }), true);
  expect(view()?.status).toBe("failed");
  tools.observeItem(AGENT, THREAD, TURN, shell({ id: "tool-3", exitCode: 0 }), true);
  expect(view()?.status).toBe("done");
});

it("does not let a completed tool replace a different tool that still runs", () => {
  begin(shell({ id: "tool-1", command: "first" }));
  tools.observeItem(AGENT, THREAD, TURN, shell({ id: "tool-2", command: "second" }), true);
  expect(view()).toMatchObject({ id: "tool-1", command: "first", status: "running" });
  tools.observeItem(AGENT, THREAD, TURN, shell({ id: "tool-1", command: "first" }), true);
  tools.observeItem(AGENT, THREAD, TURN, shell({ id: "tool-2", command: "second" }), true);
  expect(view()).toMatchObject({ id: "tool-2", command: "second", status: "done" });
});

it("lets a new running tool replace a finished one and resets its output", () => {
  tools.observeItem(AGENT, THREAD, TURN, shell({ aggregatedOutput: "old" }), true);
  begin(shell({ id: "tool-2", command: "next" }));
  expect(view()).toMatchObject({ id: "tool-2", command: "next", output: "", status: "running" });
});

it("keeps the output of the tool when a later update has none", () => {
  begin(shell({ aggregatedOutput: "line one" }));
  begin(shell());
  expect(view()?.output).toBe("line one");
});

it.each([
  ["a shell command", shell({ command: "bun test" }), "bun test"],
  [
    "a command list",
    { type: "toolCall", id: "t", name: "run", arguments: { command: ["git", "status"] } },
    "git status",
  ],
  [
    "a command text in the arguments",
    { type: "toolCall", id: "t", name: "run", input: { command: "make all" } },
    "make all",
  ],
  [
    "a tool with a file path",
    { type: "toolCall", id: "t", name: "Read", arguments: { file_path: "/a/b.ts" } },
    "Read /a/b.ts",
  ],
  ["a tool with a pattern", { type: "toolCall", id: "t", name: "Grep", input: { pattern: "todo" } }, "Grep todo"],
  ["a tool with only a name", { type: "toolCall", id: "t", name: "Think" }, "Think"],
  ["a blank target", { type: "toolCall", id: "t", name: "Read", arguments: { path: "  " } }, "Read"],
  [
    "a blank command in the arguments",
    { type: "toolCall", id: "t", name: "Read", arguments: { command: " " } },
    "Read",
  ],
  ["an item with a type only", { type: "fileChange", id: "t" }, "fileChange"],
] satisfies Array<[string, ThreadItem, string]>)("shows the command of %s", (_name, item, expected) => {
  begin(item);
  expect(view()?.command).toBe(expected);
});

it("hides secrets in the command and the output", () => {
  begin(shell({ command: "curl -H SECRET", aggregatedOutput: "token SECRET" }));
  expect(view()).toMatchObject({ command: "curl -H [redacted]", output: "token [redacted]" });
});

it("cuts the command at the limit and adds an ellipsis only above it", () => {
  begin(shell({ command: "a".repeat(LIVE_TOOL_COMMAND_LIMIT) }));
  expect(view()?.command).toBe("a".repeat(LIVE_TOOL_COMMAND_LIMIT));
  begin(shell({ command: "a".repeat(LIVE_TOOL_COMMAND_LIMIT + 1) }));
  const cut = view()?.command ?? "";
  expect(cut).toHaveLength(LIVE_TOOL_COMMAND_LIMIT);
  expect(cut.endsWith("…")).toBe(true);
});

it("does not cut a surrogate pair in half at the end of the command", () => {
  begin(shell({ command: `${"a".repeat(LIVE_TOOL_COMMAND_LIMIT - 2)}😀tail` }));
  const cut = view()?.command ?? "";
  expect(cut).toBe(`${"a".repeat(LIVE_TOOL_COMMAND_LIMIT - 2)}…`);
});

it("keeps the end of a long output and the whole output at the exact limit", () => {
  begin(shell({ aggregatedOutput: "x".repeat(LIVE_TOOL_OUTPUT_LIMIT) }));
  expect(view()?.output).toHaveLength(LIVE_TOOL_OUTPUT_LIMIT);
  begin(shell({ aggregatedOutput: `START${"x".repeat(LIVE_TOOL_OUTPUT_LIMIT)}` }));
  const kept = view()?.output ?? "";
  expect(kept).toHaveLength(LIVE_TOOL_OUTPUT_LIMIT);
  expect(kept.startsWith("START")).toBe(false);
});

it("drops trailing whitespace of the output but not leading whitespace", () => {
  begin(shell({ aggregatedOutput: "  text \n\n" }));
  expect(view()?.output).toBe("  text");
});

it("does not start the output in the middle of a surrogate pair", () => {
  begin(shell({ aggregatedOutput: `😀${"x".repeat(LIVE_TOOL_OUTPUT_LIMIT - 1)}` }));
  const kept = view()?.output ?? "";
  expect(kept).toHaveLength(LIVE_TOOL_OUTPUT_LIMIT - 1);
  expect(kept.startsWith("x")).toBe(true);
});

it("reads output from nested structures and picks the first usable key", () => {
  begin(shell({ aggregatedOutput: undefined, output: [{ text: "a" }, { content: [{ text: "b" }] }, 5, ""] }));
  expect(view()?.output).toBe("a\nb");
  begin(shell({ aggregatedOutput: "", stdout: "from stdout", stderr: "from stderr" }));
  expect(view()?.output).toBe("from stdout");
  begin(shell({ id: "tool-2", result: { deep: { text: "x" } } }));
  expect(view()?.output).toBe("");
});

it("cuts the id to its limit so that output deltas still match", () => {
  const longId = "i".repeat(LIVE_TOOL_ID_LIMIT + 50);
  begin(shell({ id: longId }));
  expect(view()?.id).toBe("i".repeat(LIVE_TOOL_ID_LIMIT));
  tools.outputDelta({ turnId: TURN, itemId: longId, delta: "more" });
  expect(view()?.output).toBe("more");
});

it("sends the first output delta at once and sends later deltas not more than every 250 ms", () => {
  begin();
  view();
  clock += 1000;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "one" });
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    type: "turn-progress",
    agentId: AGENT,
    threadId: THREAD,
    turnId: TURN,
    detail: "Working.",
    running: true,
    tool: { id: "tool-1", output: "one", status: "running" },
  });
  clock += 100;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: " two" });
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: " three" });
  expect(events).toHaveLength(1);
  clock += 150;
  vi.advanceTimersByTime(150);
  expect(events).toHaveLength(2);
  expect(events[1]?.tool?.output).toBe("one two three");
});

it("sends a delta at once when exactly 250 ms have passed", () => {
  begin();
  view();
  clock += 250;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "x" });
  expect(events).toHaveLength(1);
});

it("includes the activity in an event only when there is one", () => {
  begin();
  tools.progress(AGENT, THREAD, TURN, "Working.", "Reading files");
  clock += 1000;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "x" });
  expect(events[0]?.activity).toBe("Reading files");
  tools.progress(AGENT, THREAD, TURN, "Working.", null);
  clock += 1000;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "y" });
  expect(events[1]).not.toHaveProperty("activity");
});

it("ignores a delta for another turn, another tool, a finished tool or without text", () => {
  begin();
  view();
  clock += 1000;
  tools.outputDelta({ turnId: "turn-unknown", itemId: "tool-1", delta: "x" });
  tools.outputDelta({ turnId: TURN, itemId: "tool-9", delta: "x" });
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "" });
  tools.outputDelta({ turnId: TURN, itemId: "tool-1" });
  tools.outputDelta({ turnId: TURN, delta: "x" });
  tools.outputDelta(null);
  tools.observeItem(AGENT, THREAD, TURN, shell(), true);
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "late" });
  expect(events).toEqual([]);
  expect(view()?.output).toBe("");
});

it("sends no event before the turn has a detail or after the turn stopped running", () => {
  begin();
  clock += 1000;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "x" });
  expect(events).toEqual([]);
  view();
  runningTurns.delete(TURN);
  clock += 1000;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "y" });
  expect(events).toEqual([]);
});

it("cancels a waiting event when progress is read", () => {
  begin();
  view();
  clock += 1000;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "a" });
  clock += 10;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "b" });
  view();
  clock += 500;
  vi.advanceTimersByTime(500);
  expect(events).toHaveLength(1);
});

it("keeps only the tail of the raw output at twice the output limit", () => {
  begin(shell({ aggregatedOutput: "a".repeat(LIVE_TOOL_OUTPUT_LIMIT * 2) }));
  clock += 1000;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "END" });
  expect(view()?.output.endsWith("END")).toBe(true);
  expect(view()?.output).toHaveLength(LIVE_TOOL_OUTPUT_LIMIT);
});

it("lists the running turn of each agent that the caller asks for", () => {
  runningTurns.add("turn-2").add("turn-3");
  begin(shell({ command: "one" }), TURN);
  tools.progress(AGENT, THREAD, TURN, "First detail.", "Act");
  tools.progress("agent-2", "thread-2", "turn-2", "Second detail.", null);
  tools.progress("agent-3", "thread-3", "turn-3", "Third detail.", null);
  const snapshot = tools.snapshot(new Set([AGENT, "agent-2"]));
  expect(snapshot).toHaveLength(2);
  expect(snapshot[0]).toMatchObject({
    agentId: AGENT,
    threadId: THREAD,
    turnId: TURN,
    detail: "First detail.",
    activity: "Act",
    tool: { command: "one" },
  });
  expect(snapshot[1]).toEqual({
    agentId: "agent-2",
    threadId: "thread-2",
    turnId: "turn-2",
    detail: "Second detail.",
  });
});

it("leaves out turns that stopped or have no detail", () => {
  runningTurns.add("turn-2");
  tools.progress(AGENT, THREAD, TURN, "Detail.", null);
  tools.progress("agent-2", "thread-2", "turn-2", "", null);
  runningTurns.delete(TURN);
  expect(tools.snapshot(new Set([AGENT, "agent-2"]))).toEqual([]);
});

it("shows only the newest turn of an agent", () => {
  runningTurns.add("turn-2");
  tools.progress(AGENT, THREAD, TURN, "Old.", null);
  tools.progress(AGENT, THREAD, "turn-2", "New.", null);
  expect(tools.snapshot(new Set([AGENT])).map((entry) => entry.turnId)).toEqual(["turn-2"]);
});

it("cuts the detail of the snapshot and of an event at the input limit", () => {
  const limit = INPUT_LIMITS.promptQuestion;
  tools.progress(AGENT, THREAD, TURN, "d".repeat(limit), null);
  expect(tools.snapshot(new Set([AGENT]))[0]?.detail).toHaveLength(limit);
  tools.progress(AGENT, THREAD, TURN, "d".repeat(limit + 1), null);
  const cut = tools.snapshot(new Set([AGENT]))[0]?.detail ?? "";
  expect(cut).toHaveLength(limit);
  expect(cut.endsWith("…")).toBe(true);
  begin();
  clock += 1000;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "x" });
  expect(events[0]?.detail).toHaveLength(limit);
});

it("forgets the oldest turn when more than 64 turns are known", () => {
  const first = "turn-0";
  const all = Array.from({ length: 64 }, (_unused, index) => `turn-${index}`);
  for (const turnId of all) runningTurns.add(turnId);
  all.forEach((turnId, index) => {
    tools.progress(`agent-${index}`, THREAD, turnId, "Detail.", null);
  });
  const agents = new Set(all.map((_turnId, index) => `agent-${index}`));
  expect(tools.snapshot(agents)).toHaveLength(64);
  runningTurns.add("turn-64");
  tools.progress("agent-64", THREAD, "turn-64", "Detail.", null);
  agents.add("agent-64");
  const turnIds = tools.snapshot(agents).map((entry) => entry.turnId);
  expect(turnIds).toHaveLength(64);
  expect(turnIds).not.toContain(first);
  expect(turnIds).toContain("turn-64");
});

it("sends no event for a turn that was forgotten while its event waited", () => {
  begin();
  view();
  clock += 1000;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "a" });
  clock += 10;
  tools.outputDelta({ turnId: TURN, itemId: "tool-1", delta: "b" });
  for (let index = 0; index < 64; index++) tools.progress(`other-${index}`, THREAD, `other-turn-${index}`, "x", null);
  clock += 500;
  vi.advanceTimersByTime(500);
  expect(events).toHaveLength(1);
});
