import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import { afterEach, beforeEach, expect, it } from "vitest";
import { BUILDER_REPLY_HOLDS_FILE, BuilderReplyHolds, type HeldAnswer, heldAnswer } from "./builder-reply-holds";

const AGENT = "agent-teammate";

let root: string;
let path: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "marion-reply-holds-"));
  path = join(root, "state", BUILDER_REPLY_HOLDS_FILE);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function storedFile(): Promise<{ version: number; holds: unknown[] }> {
  return JSON.parse(await readFile(path, "utf8"));
}

it("keeps a hold across a restart and creates the folder", async () => {
  new BuilderReplyHolds(path).hold(AGENT, "request-1", "turn-1", ["run-1", "run-2"], "thread-1");
  const reloaded = new BuilderReplyHolds(path);
  expect(reloaded.holdsRequest(AGENT, "request-1")).toBe(true);
  expect(reloaded.hasRun(AGENT, "run-2")).toBe(true);
  expect(reloaded.list()).toEqual([
    {
      agentId: AGENT,
      requestId: "request-1",
      startTurnId: "turn-1",
      threadId: "thread-1",
      runs: { "run-1": { state: "running" }, "run-2": { state: "running" } },
    },
  ]);
  expect((await readdir(join(root, "state"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

it("holds nothing for an empty run list", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", [], null);
  expect(holds.list()).toEqual([]);
  expect(holds.holdsRequest(AGENT, "request-1")).toBe(false);
});

it("ignores a second hold for the same request and agent", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1"], null);
  holds.hold(AGENT, "request-1", "turn-2", ["run-2"], "thread-2");
  expect(holds.list()).toHaveLength(1);
  expect(holds.hasRun(AGENT, "run-2")).toBe(false);
  holds.hold("agent-other", "request-1", "turn-3", ["run-3"], null);
  expect(holds.list()).toHaveLength(2);
});

function readyRequests(holds: BuilderReplyHolds): string[] {
  return holds.ready().map((hold) => hold.requestId);
}

function answerOf(holds: BuilderReplyHolds, requestId: string): HeldAnswer | null {
  const hold = holds.ready().find((candidate) => candidate.requestId === requestId);
  return hold ? heldAnswer(hold) : null;
}

it("answers with all texts in order after every run reported, and stays saved until the answer is sent", async () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1", "run-2", "run-3"], "thread-1");
  holds.reported(AGENT, "run-2", "Second.");
  holds.reported(AGENT, "run-1", "First.");
  expect(holds.ready()).toEqual([]);
  const restarted = new BuilderReplyHolds(path);
  restarted.reported(AGENT, "run-3", "Third.");
  expect(answerOf(restarted, "request-1")).toEqual({ kind: "result", text: "First.\n\nSecond.\n\nThird." });
  const afterFailedSend = new BuilderReplyHolds(path);
  expect(answerOf(afterFailedSend, "request-1")).toEqual({ kind: "result", text: "First.\n\nSecond.\n\nThird." });
  afterFailedSend.sent(AGENT, "request-1");
  expect(afterFailedSend.list()).toEqual([]);
  expect((await storedFile()).holds).toEqual([]);
});

it("serves two holds that share one run and keeps the open one", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-shared"], null);
  holds.hold(AGENT, "request-2", "turn-2", ["run-shared", "run-other"], null);
  holds.reported(AGENT, "run-shared", "Shared result.");
  expect(readyRequests(holds)).toEqual(["request-1"]);
  holds.sent(AGENT, "request-1");
  expect(holds.list().map((hold) => hold.requestId)).toEqual(["request-2"]);
  holds.reported(AGENT, "run-other", "Other result.");
  expect(answerOf(holds, "request-2")).toEqual({ kind: "result", text: "Shared result.\n\nOther result." });
});

it("keeps holds of two requests apart when each has its own runs", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-a", "run-b"], null);
  holds.hold(AGENT, "request-2", "turn-2", ["run-c"], null);
  holds.reported(AGENT, "run-a", "A.");
  holds.reported(AGENT, "run-c", "C.");
  expect(readyRequests(holds)).toEqual(["request-2"]);
  expect(answerOf(holds, "request-2")).toEqual({ kind: "result", text: "C." });
});

it("does not change anything for a run of another agent or an unknown run", async () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1"], null);
  const before = await readFile(path, "utf8");
  holds.reported("agent-other", "run-1", "Text.");
  holds.reported(AGENT, "run-unknown", "Text.");
  holds.ended("agent-other", "run-1", "builder-failed");
  holds.sent("agent-other", "request-1");
  expect(holds.ready()).toEqual([]);
  expect(await readFile(path, "utf8")).toBe(before);
});

it("counts a repeated report of the same run only once", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1", "run-2"], null);
  holds.reported(AGENT, "run-1", "Old.");
  holds.reported(AGENT, "run-1", "New.");
  expect(holds.ready()).toEqual([]);
  holds.reported(AGENT, "run-2", "Last.");
  expect(answerOf(holds, "request-1")).toEqual({ kind: "result", text: "New.\n\nLast." });
});

it("waits for the running siblings of a failed run and says which part failed", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1", "run-2", "run-3"], null);
  holds.ended(AGENT, "run-1", "builder-failed");
  holds.ended(AGENT, "run-2", "builder-stopped");
  expect(holds.ready()).toEqual([]);
  const restarted = new BuilderReplyHolds(path);
  restarted.reported(AGENT, "run-3", "Part three is done.");
  const answer = answerOf(restarted, "request-1");
  expect(answer?.kind).toBe("result");
  if (answer?.kind !== "result") return;
  expect(answer.text).toContain("Part three is done.");
  expect(answer.text).toContain("2 of 3 Builders for this request did not finish.");
  expect(answer.text).toContain("1 failed before it finished");
  expect(answer.text).toContain("1 was stopped before it finished");
});

it("keeps the first outcome of an ended run and adds the later text of its report", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1", "run-2"], null);
  holds.ended(AGENT, "run-1", "builder-failed");
  holds.ended(AGENT, "run-1", "builder-lost");
  holds.reported(AGENT, "run-1", "The tests did not start.");
  holds.reported(AGENT, "run-2", "Done.");
  holds.ended(AGENT, "run-2", "builder-stopped");
  expect(holds.list()[0]?.runs).toEqual({
    "run-1": { state: "ended", reason: "builder-failed", text: "The tests did not start." },
    "run-2": { state: "reported", text: "Done." },
  });
});

it("waits for a run that the report turn of an earlier run started", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1"], null);
  holds.reported(AGENT, "run-1", "I started one more Builder.", { "run-2": { state: "running" } });
  expect(holds.ready()).toEqual([]);
  holds.reported(AGENT, "run-2", "Everything is done.");
  expect(answerOf(holds, "request-1")).toEqual({ kind: "result", text: "Everything is done." });
});

it("gives a failure with the reason when the only run ended without a text", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(
    AGENT,
    "request-1",
    "turn-1",
    { "run-1": { state: "ended", reason: "builder-stopped" } },
    null,
    "I started a Builder.",
  );
  expect(answerOf(holds, "request-1")).toEqual({
    kind: "failure",
    reason: "builder-stopped",
    note: "I started a Builder.",
  });
});

it("keeps a combined answer inside the message limit with its warning", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1", "run-2", "run-3"], null);
  holds.reported(AGENT, "run-1", "a".repeat(INPUT_LIMITS.messageText));
  holds.reported(AGENT, "run-2", "b".repeat(INPUT_LIMITS.messageText));
  holds.ended(AGENT, "run-3", "builder-lost");
  const answer = answerOf(holds, "request-1");
  expect(answer?.kind === "result" && answer.text.length <= INPUT_LIMITS.messageText).toBe(true);
  expect(answer?.kind === "result" && answer.text.includes("stopped when Marion Agent restarted")).toBe(true);
});

it("keeps a reported text and a running run after a restart", () => {
  new BuilderReplyHolds(path).hold(AGENT, "request-1", "turn-1", ["run-1", "run-2"], null);
  new BuilderReplyHolds(path).reported(AGENT, "run-1", "First.");
  expect(new BuilderReplyHolds(path).list()[0]?.runs).toEqual({
    "run-1": { state: "reported", text: "First." },
    "run-2": { state: "running" },
  });
});

it("forgets only the holds of one agent", async () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1"], null);
  holds.hold("agent-other", "request-2", "turn-2", ["run-2"], null);
  holds.forgetAgent(AGENT);
  expect(holds.list().map((hold) => hold.agentId)).toEqual(["agent-other"]);
  const before = await readFile(path, "utf8");
  holds.forgetAgent("agent-unknown");
  expect(await readFile(path, "utf8")).toBe(before);
});

it("starts empty when the file is missing and writes no file for a read", () => {
  expect(new BuilderReplyHolds(path).list()).toEqual([]);
});

it.each([
  ["not JSON", "{ nope"],
  ["empty", ""],
  ["wrong shape", JSON.stringify({ version: 1 })],
  ["an array", "[]"],
  ["holds not a list", JSON.stringify({ version: 1, holds: {} })],
  ["version not a number", JSON.stringify({ version: "1", holds: [] })],
])("treats a damaged file (%s) as empty and replaces it on the next save", async (_name, contents) => {
  await mkdir(join(root, "state"), { recursive: true });
  await writeFile(path, contents);
  const holds = new BuilderReplyHolds(path);
  expect(holds.list()).toEqual([]);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1"], null);
  expect(new BuilderReplyHolds(path).holdsRequest(AGENT, "request-1")).toBe(true);
});

it("drops stored holds that cannot be read and keeps the valid ones", async () => {
  await mkdir(join(root, "state"), { recursive: true });
  const valid = {
    agentId: AGENT,
    requestId: "request-1",
    startTurnId: "turn-1",
    threadId: 7,
    runs: { "run-1": { state: "reported", text: "Done." } },
  };
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      holds: [
        valid,
        { ...valid, requestId: "request-2", runs: { "run-1": { state: "reported" } } },
        { ...valid, requestId: "request-3", runs: { "run-1": { state: "unknown" } } },
        { ...valid, requestId: "request-4", runs: [] },
        { ...valid, requestId: 5 },
        null,
      ],
    }),
  );
  expect(new BuilderReplyHolds(path).list()).toEqual([{ ...valid, threadId: null }]);
});

it("leaves a file from a newer version unchanged and keeps changes only in memory", async () => {
  await mkdir(join(root, "state"), { recursive: true });
  const newer = JSON.stringify({ version: 2, holds: [{ future: true }] });
  await writeFile(path, newer);
  const holds = new BuilderReplyHolds(path);
  expect(holds.list()).toEqual([]);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1"], null);
  expect(holds.holdsRequest(AGENT, "request-1")).toBe(true);
  holds.reported(AGENT, "run-1", "Done.");
  expect(readyRequests(holds)).toEqual(["request-1"]);
  expect(await readFile(path, "utf8")).toBe(newer);
});

it("reads a file of the current version and writes the same version", async () => {
  await mkdir(join(root, "state"), { recursive: true });
  await writeFile(path, JSON.stringify({ version: 1, holds: [] }));
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1"], null);
  expect((await storedFile()).version).toBe(1);
  expect((await storedFile()).holds).toHaveLength(1);
});

it("throws and keeps the old file when the file cannot be saved", async () => {
  await mkdir(path, { recursive: true });
  const holds = new BuilderReplyHolds(path);
  expect(() => holds.hold(AGENT, "request-1", "turn-1", ["run-1"], null)).toThrow(
    "Could not save the Builder reply holds.",
  );
  expect((await readdir(root, { recursive: true })).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});
