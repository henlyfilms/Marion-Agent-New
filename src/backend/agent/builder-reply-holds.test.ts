import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { BUILDER_REPLY_HOLDS_FILE, BuilderReplyHolds } from "./builder-reply-holds";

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

it("waits until every Builder run of a hold has reported, then answers with all texts in order", async () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1", "run-2", "run-3"], "thread-1");
  expect(holds.reported(AGENT, "run-2", "Second.")).toEqual([{ kind: "waits" }]);
  expect(holds.reported(AGENT, "run-1", "First.")).toEqual([{ kind: "waits" }]);
  const restarted = new BuilderReplyHolds(path);
  const outcomes = restarted.reported(AGENT, "run-3", "Third.");
  expect(outcomes).toHaveLength(1);
  const outcome = outcomes[0];
  expect(outcome?.kind).toBe("answer");
  if (outcome?.kind !== "answer") return;
  expect(outcome.text).toBe("First.\n\nSecond.\n\nThird.");
  expect(outcome.hold.requestId).toBe("request-1");
  expect(outcome.hold.threadId).toBe("thread-1");
  expect(restarted.list()).toEqual([]);
  expect((await storedFile()).holds).toEqual([]);
});

it("answers a hold with one run at once", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1"], null);
  const [outcome] = holds.reported(AGENT, "run-1", "Done.");
  expect(outcome).toMatchObject({ kind: "answer", text: "Done." });
  expect(holds.holdsRequest(AGENT, "request-1")).toBe(false);
});

it("serves two holds that share one run and keeps the open one", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-shared"], null);
  holds.hold(AGENT, "request-2", "turn-2", ["run-shared", "run-other"], null);
  const outcomes = holds.reported(AGENT, "run-shared", "Shared result.");
  expect(outcomes.map((outcome) => outcome.kind)).toEqual(["answer", "waits"]);
  expect(holds.list().map((hold) => hold.requestId)).toEqual(["request-2"]);
  const [final] = holds.reported(AGENT, "run-other", "Other result.");
  expect(final).toMatchObject({ kind: "answer", text: "Shared result.\n\nOther result." });
});

it("keeps holds of two requests apart when each has its own runs", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-a", "run-b"], null);
  holds.hold(AGENT, "request-2", "turn-2", ["run-c"], null);
  expect(holds.reported(AGENT, "run-a", "A.")).toEqual([{ kind: "waits" }]);
  expect(holds.reported(AGENT, "run-c", "C.")).toMatchObject([{ kind: "answer", text: "C." }]);
  expect(holds.list().map((hold) => hold.requestId)).toEqual(["request-1"]);
});

it("does not change anything for a run of another agent or an unknown run", async () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1"], null);
  const before = await readFile(path, "utf8");
  expect(holds.reported("agent-other", "run-1", "Text.")).toEqual([]);
  expect(holds.reported(AGENT, "run-unknown", "Text.")).toEqual([]);
  expect(holds.release("agent-other", "run-1")).toEqual([]);
  expect(await readFile(path, "utf8")).toBe(before);
});

it("counts a repeated report of the same run only once", () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1", "run-2"], null);
  expect(holds.reported(AGENT, "run-1", "Old.")).toEqual([{ kind: "waits" }]);
  expect(holds.reported(AGENT, "run-1", "New.")).toEqual([{ kind: "waits" }]);
  expect(holds.reported(AGENT, "run-2", "Last.")).toMatchObject([{ kind: "answer", text: "New.\n\nLast." }]);
});

it("keeps a reported text and a running run after a restart", () => {
  new BuilderReplyHolds(path).hold(AGENT, "request-1", "turn-1", ["run-1", "run-2"], null);
  new BuilderReplyHolds(path).reported(AGENT, "run-1", "First.");
  expect(new BuilderReplyHolds(path).list()[0]?.runs).toEqual({
    "run-1": { state: "reported", text: "First." },
    "run-2": { state: "running" },
  });
});

it("releases every hold that waits for a run", async () => {
  const holds = new BuilderReplyHolds(path);
  holds.hold(AGENT, "request-1", "turn-1", ["run-1"], null);
  holds.hold(AGENT, "request-2", "turn-2", ["run-1", "run-2"], null);
  holds.hold(AGENT, "request-3", "turn-3", ["run-3"], null);
  const released = holds.release(AGENT, "run-1");
  expect(released.map((hold) => hold.requestId)).toEqual(["request-1", "request-2"]);
  expect(holds.list().map((hold) => hold.requestId)).toEqual(["request-3"]);
  expect((await storedFile()).holds).toHaveLength(1);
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
  expect(holds.reported(AGENT, "run-1", "Done.")).toMatchObject([{ kind: "answer" }]);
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
