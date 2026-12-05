import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { AgentStore } from "../src/backend/agent-store";
import { MarionDatabase } from "../src/backend/marion-database";
import { parseUpdateAgent } from "../src/main/ipc/agent-inputs";

const OUT = resolve(import.meta.dirname, "../.marion-build/builder-location-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-builder-location-"));
const userData = join(root, "user-data");
const home = join(root, "home");
mkdirSync(userData, { recursive: true });
mkdirSync(home, { recursive: true });
const checks: string[] = [];

async function open() {
  const database = new MarionDatabase(userData);
  const store = new AgentStore(userData, home, database);
  await Effect.runPromise(store.initialize());
  return { database, store };
}

try {
  const first = await open();
  const agent = await Effect.runPromise(
    first.store.createAgent({ name: "Barry", description: "Builds", avatarSeed: "barry", avatarHue: null }),
  );
  assert.equal(agent.builderLocation, undefined);
  const cloud = await Effect.runPromise(first.store.updateAgent({ agentId: agent.id, builderLocation: "cloud" }));
  assert.equal(cloud.builderLocation, "cloud");
  first.database.close();
  checks.push("Cloud is saved");

  const second = await open();
  assert.equal(second.store.get(agent.id)?.builderLocation, "cloud");
  checks.push("Cloud survives a restart");
  const local = await Effect.runPromise(second.store.updateAgent({ agentId: agent.id, builderLocation: "local" }));
  assert.equal(local.builderLocation, undefined);
  second.database.close();

  const third = await open();
  assert.equal(third.store.get(agent.id)?.builderLocation, undefined);
  third.database.close();
  checks.push("Local is the stored default after a restart");

  assert.deepEqual(parseUpdateAgent({ agentId: agent.id, builderLocation: "cloud" }), {
    agentId: agent.id,
    builderLocation: "cloud",
  });
  assert.throws(() => parseUpdateAgent({ agentId: agent.id, builderLocation: "remote" }), /Builder location/);
  checks.push("IPC accepts only local or cloud");

  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ passed: true, checks }, null, 2));
  process.stdout.write(`PASS ${checks.length} checks\n`);
} finally {
  await rm(root, { recursive: true, force: true });
}
