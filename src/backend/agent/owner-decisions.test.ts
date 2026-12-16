import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OWNER_DECISIONS_FILE, type OwnerDecision, OwnerDecisionStore } from "./owner-decisions";

let root: string;
let path: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "marion-owner-decisions-"));
  path = join(root, "state", OWNER_DECISIONS_FILE);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function decision(overrides: Partial<OwnerDecision> = {}): OwnerDecision {
  return {
    agentId: "agent-1",
    publicThreadId: "thread-1",
    turnId: "turn-1",
    messageId: "message-1",
    requestId: "request-1",
    responseKind: "user-input",
    ...overrides,
  };
}

async function writeStored(contents: string): Promise<void> {
  await mkdir(join(root, "state"), { recursive: true });
  await writeFile(path, contents);
}

it("saves decisions and loads them again in a new store", async () => {
  const store = new OwnerDecisionStore(path);
  store.add(decision());
  store.add(decision({ messageId: "message-2", requestId: 42, responseKind: "dynamic-tool" }));
  expect(new OwnerDecisionStore(path).list()).toEqual([
    decision(),
    decision({ messageId: "message-2", requestId: 42, responseKind: "dynamic-tool" }),
  ]);
  expect(JSON.parse(await readFile(path, "utf8")).version).toBe(1);
  expect((await readdir(join(root, "state"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

it("accepts every response kind", () => {
  const store = new OwnerDecisionStore(path);
  store.add(decision({ messageId: "a", responseKind: "dynamic-tool" }));
  store.add(decision({ messageId: "b", responseKind: "user-input" }));
  store.add(decision({ messageId: "c", responseKind: "ui-block" }));
  expect(new OwnerDecisionStore(path).list().map((item) => item.responseKind)).toEqual([
    "dynamic-tool",
    "user-input",
    "ui-block",
  ]);
});

it("finds a decision by agent and message", () => {
  const store = new OwnerDecisionStore(path);
  store.add(decision());
  expect(store.has("agent-1", "message-1")).toBe(true);
  expect(store.has("agent-2", "message-1")).toBe(false);
  expect(store.has("agent-1", "message-2")).toBe(false);
});

it("keeps the first decision when the same message is added twice", async () => {
  const store = new OwnerDecisionStore(path);
  store.add(decision({ requestId: "first" }));
  store.add(decision({ requestId: "second" }));
  expect(store.list()).toEqual([decision({ requestId: "first" })]);
  store.add(decision({ agentId: "agent-2", requestId: "other" }));
  expect(store.list()).toHaveLength(2);
});

it("removes one decision and leaves the others", async () => {
  const store = new OwnerDecisionStore(path);
  store.add(decision());
  store.add(decision({ agentId: "agent-2" }));
  store.add(decision({ messageId: "message-2" }));
  store.remove("agent-1", "message-1");
  expect(new OwnerDecisionStore(path).list()).toEqual([
    decision({ agentId: "agent-2" }),
    decision({ messageId: "message-2" }),
  ]);
});

it("writes no file for a remove of an unknown decision", async () => {
  const store = new OwnerDecisionStore(path);
  store.remove("agent-1", "message-1");
  await expect(readFile(path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
});

it("starts empty when the file is missing", () => {
  expect(new OwnerDecisionStore(path).list()).toEqual([]);
});

it.each([
  ["not JSON", "{ nope"],
  ["empty", ""],
  ["wrong shape", JSON.stringify({ version: 1 })],
  ["an array", "[]"],
  ["decisions not a list", JSON.stringify({ version: 1, decisions: {} })],
  ["version not a number", JSON.stringify({ version: "1", decisions: [] })],
])("treats a damaged file (%s) as empty and replaces it on the next save", async (_name, contents) => {
  await writeStored(contents);
  const store = new OwnerDecisionStore(path);
  expect(store.list()).toEqual([]);
  store.add(decision());
  expect(new OwnerDecisionStore(path).list()).toEqual([decision()]);
});

it("drops stored decisions that cannot be read and keeps the valid ones", async () => {
  await writeStored(
    JSON.stringify({
      version: 1,
      decisions: [
        decision(),
        { ...decision(), responseKind: "other" },
        { ...decision(), requestId: null },
        { ...decision(), requestId: true },
        { ...decision(), turnId: 3 },
        { ...decision(), agentId: undefined },
        "text",
        null,
      ],
    }),
  );
  expect(new OwnerDecisionStore(path).list()).toEqual([decision()]);
});

it("keeps a request id of 0", async () => {
  const store = new OwnerDecisionStore(path);
  store.add(decision({ requestId: 0 }));
  expect(new OwnerDecisionStore(path).list()[0]?.requestId).toBe(0);
});

it("leaves a file from a newer version unchanged and keeps changes only in memory", async () => {
  const newer = JSON.stringify({ version: 2, decisions: [{ future: true }] });
  await writeStored(newer);
  const store = new OwnerDecisionStore(path);
  expect(store.list()).toEqual([]);
  store.add(decision());
  expect(store.has("agent-1", "message-1")).toBe(true);
  store.remove("agent-1", "message-1");
  expect(store.list()).toEqual([]);
  expect(await readFile(path, "utf8")).toBe(newer);
});

it("throws and leaves no temporary file when the file cannot be saved", async () => {
  await mkdir(path, { recursive: true });
  const store = new OwnerDecisionStore(path);
  expect(() => store.add(decision())).toThrow("Could not save the owner decisions.");
  expect((await readdir(root, { recursive: true })).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});
