import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentStore } from "./agent-store";
import { MarionDatabase } from "./marion-database";

let root: string;
let database: MarionDatabase;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "marion-agent-activity-time-"));
  database = new MarionDatabase(join(root, "data"));
});

afterEach(async () => {
  vi.useRealTimers();
  database.close();
  await rm(root, { recursive: true, force: true });
});

it("keeps the last message time of a bot when only its settings change", async () => {
  const store = new AgentStore(join(root, "data"), root, database);
  await Effect.runPromise(store.initialize());
  const agent = await Effect.runPromise(store.getOrCreate("chief"));
  await Effect.runPromise(store.ensureThreadId(agent.id));
  const messageTime = store.get(agent.id)?.updatedAt;
  expect(messageTime).toEqual(expect.any(String));
  vi.useFakeTimers({ now: Date.now() + 60_000, toFake: ["Date"] });
  await Effect.runPromise(store.updateAgent({ agentId: agent.id, name: "Chief renamed", reasoningEffort: "low" }));
  expect(store.get(agent.id)).toMatchObject({ name: "Chief renamed", updatedAt: messageTime });
});
