import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { expect, it } from "vitest";
import { AgentStore } from "../agent-store";
import { MarionDatabase } from "../marion-database";

it("never makes an empty bot from an unknown id on another computer", async () => {
  const root = await mkdtemp(join(tmpdir(), "marion-unknown-agent-"));
  const database = new MarionDatabase(join(root, "data"));
  try {
    const store = new AgentStore(join(root, "data"), root, database);
    await Effect.runPromise(store.initialize());
    store.refuseMovedAgents(() => false, true);
    const before = store.list().length;
    await expect(Effect.runPromise(store.getOrCreate("gone"))).rejects.toThrow();
    expect(store.list()).toHaveLength(before);
  } finally {
    database.close();
    await rm(root, { recursive: true, force: true });
  }
});
