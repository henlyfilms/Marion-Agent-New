import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AGENT_ROLE_MODES } from "@marion/contracts/ipc";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import { builderInstruction } from "../src/backend/agent/developer-instructions";
import { AgentStore } from "../src/backend/agent-store";
import { MarionDatabase } from "../src/backend/marion-database";
import { parseUpdateAgent } from "../src/main/ipc/agent-inputs";

const OUT = resolve(import.meta.dirname, "../.marion-build/agent-role-mode-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-agent-role-mode-"));
const checks: string[] = [];

function profile(name: string) {
  const userData = join(root, name, "user-data");
  const home = join(root, name, "home");
  mkdirSync(userData, { recursive: true });
  mkdirSync(home, { recursive: true });
  return { userData, home };
}

async function open(paths: { userData: string; home: string }) {
  const database = new MarionDatabase(paths.userData);
  const store = new AgentStore(paths.userData, paths.home, database);
  await Effect.runPromise(store.initialize());
  return { database, store };
}

function editStoredAgents(path: string, edit: (agent: DynamicRecord) => DynamicRecord | null) {
  const db = new DatabaseSync(path);
  try {
    const rows = db.prepare("SELECT agent_id, agent_json FROM projection_agents").all();
    for (const row of rows) {
      const next = edit(JSON.parse(String(row.agent_json)));
      const agentId = String(row.agent_id);
      if (next === null) db.prepare("DELETE FROM projection_agents WHERE agent_id = ?").run(agentId);
      else
        db.prepare("UPDATE projection_agents SET agent_json = ? WHERE agent_id = ?").run(JSON.stringify(next), agentId);
    }
  } finally {
    db.close();
  }
}

function storedAgent(path: string, agentId: string): DynamicRecord {
  const db = new DatabaseSync(path);
  try {
    const row = db.prepare("SELECT agent_json FROM projection_agents WHERE agent_id = ?").get(agentId);
    assert.ok(row, `No stored row for ${agentId}.`);
    return JSON.parse(String(row.agent_json));
  } finally {
    db.close();
  }
}

function withoutRoleMode(agent: DynamicRecord): DynamicRecord {
  const { roleMode: _roleMode, ...rest } = agent;
  return rest;
}

try {
  const main = profile("main");
  const first = await open(main);
  const databasePath = first.database.path;
  const ada = await Effect.runPromise(
    first.store.createAgent({ name: "Ada", description: "Builds", avatarSeed: "ada", avatarHue: null }),
  );
  assert.equal(ada.roleMode, "builder_reporter");
  checks.push("A new agent is Builder and Reporter");

  const reporter = await Effect.runPromise(first.store.updateAgent({ agentId: ada.id, roleMode: "reporter" }));
  assert.equal(reporter.roleMode, "reporter");
  const unknownRole: DynamicRecord = { roleMode: "admin" };
  const refused = await Effect.runPromise(Effect.flip(first.store.updateAgent({ agentId: ada.id, ...unknownRole })));
  assert.match(String(refused.cause), /Invalid role mode/);
  assert.equal(first.store.get(ada.id)?.roleMode, "reporter");
  const copy = await Effect.runPromise(first.store.duplicateAgent(ada.id));
  assert.equal(copy.roleMode, "reporter");
  const katie = await Effect.runPromise(
    first.store.createAgent({ name: "Katie", description: "Keeps the plan", avatarSeed: "katie", avatarHue: null }),
  );
  await Effect.runPromise(first.store.updateAgent({ agentId: katie.id, roleMode: "builder" }));
  const lead = await Effect.runPromise(
    first.store.createAgent({ name: "Lena", description: "", avatarSeed: "lena", avatarHue: null }),
  );
  await Effect.runPromise(first.store.updateAgent({ agentId: lead.id, title: "Team Lead" }));
  const bea = await Effect.runPromise(
    first.store.createAgent({ name: "Bea", description: "", avatarSeed: "bea", avatarHue: null }),
  );
  await Effect.runPromise(first.store.updateAgent({ agentId: bea.id, roleMode: "builder" }));
  const compaction = { mode: "custom", tokens: 250_000 } as const;
  await Effect.runPromise(first.store.updateAgent({ agentId: bea.id, compaction, failoverPolicy: "hold" }));
  const badSettings: DynamicRecord[] = [{ compaction: { mode: "custom", tokens: 1 } }, { failoverPolicy: "never" }];
  for (const bad of badSettings)
    await Effect.runPromise(Effect.flip(first.store.updateAgent({ agentId: bea.id, ...bad })));
  const beaCopy = await Effect.runPromise(first.store.duplicateAgent(bea.id));
  assert.deepEqual([beaCopy.compaction, beaCopy.failoverPolicy], [compaction, "hold"]);
  first.database.close();
  checks.push("A role change is saved, an unknown role is refused, and a copy keeps the role");

  const second = await open(main);
  assert.equal(second.store.get(ada.id)?.roleMode, "reporter");
  assert.equal(second.store.get(bea.id)?.roleMode, "builder");
  assert.equal(second.store.get(katie.id)?.roleMode, "builder");
  assert.equal(second.store.get(lead.id)?.roleMode, "builder_reporter");
  assert.equal(storedAgent(databasePath, katie.id).roleMode, "builder");
  assert.deepEqual(second.store.get(bea.id)?.compaction, { mode: "custom", tokens: 250_000 });
  assert.equal(second.store.get(bea.id)?.failoverPolicy, "hold");
  await Effect.runPromise(second.store.updateAgent({ agentId: bea.id, compaction: null }));
  assert.equal(second.store.get(bea.id)?.compaction, undefined);
  checks.push("The compaction and failover settings are saved, checked, copied, and reset");
  second.database.close();
  checks.push("Each role survives a restart, and the owner's choice wins over the name rule");

  editStoredAgents(databasePath, (agent) => {
    if (agent.id === katie.id) return { ...agent, roleMode: "admin" };
    if (agent.id === lead.id) return withoutRoleMode(agent);
    if (agent.id === bea.id) return { ...agent, roleMode: 7 };
    return agent;
  });
  const third = await open(main);
  assert.equal(third.store.get(katie.id)?.roleMode, "reporter");
  assert.equal(third.store.get(lead.id)?.roleMode, "reporter");
  assert.equal(third.store.get(bea.id)?.roleMode, "builder_reporter");
  assert.equal(third.store.get(ada.id)?.roleMode, "reporter");
  assert.equal(storedAgent(databasePath, katie.id).roleMode, "reporter");
  third.database.close();
  checks.push("A stored role that cannot be read, or is not there, gets the classified default");

  const eventDb = new DatabaseSync(databasePath);
  const event = eventDb
    .prepare(
      `SELECT sequence, payload_json FROM orchestration_events
       WHERE aggregate_type = 'agents' AND aggregate_id = 'agents' ORDER BY sequence DESC LIMIT 1`,
    )
    .get();
  assert.ok(event);
  const payload = JSON.parse(String(event.payload_json));
  payload.agents = payload.agents.map(withoutRoleMode);
  eventDb
    .prepare("UPDATE orchestration_events SET payload_json = ? WHERE sequence = ?")
    .run(JSON.stringify(payload), Number(event.sequence));
  eventDb.close();
  editStoredAgents(databasePath, (agent) => (agent.id === lead.id || agent.id === ada.id ? null : agent));
  const fourth = await open(main);
  assert.equal(fourth.store.get(lead.id)?.roleMode, "reporter");
  assert.equal(fourth.store.get(ada.id)?.roleMode, "builder_reporter");
  assert.equal(fourth.store.get(katie.id)?.roleMode, "reporter");
  assert.equal(storedAgent(databasePath, lead.id).roleMode, "reporter");
  fourth.database.close();
  checks.push("An agent that comes back from an old roster event gets the classified default");

  const legacy = profile("legacy");
  const agentsRoot = join(legacy.home, "Marion", "Agents");
  const legacyAgent = (id: string) => ({
    id,
    name: id === "chief" ? "Chief" : "Writer",
    description: "Keeps the old data",
    notifications: false,
    provider: "claude",
    model: "claude-opus-5-5",
    reasoningEffort: "high",
    threadId: null,
    workspacePath: join(agentsRoot, id),
    preview: "Last words",
    updatedAt: "2026-06-01T10:00:00.000Z",
    avatarSeed: `${id}-seed`,
    avatarHue: null,
    taskLimit: 2,
  });
  const chiefKept = legacyAgent("chief");
  const writerKept = { ...legacyAgent("writer"), title: "Engineer" };
  const chief = { ...chiefKept, role: "Coordinator" };
  const writer = { ...writerKept, role: "Old words" };
  mkdirSync(chief.workspacePath, { recursive: true });
  mkdirSync(writer.workspacePath, { recursive: true });
  const legacySource = `${JSON.stringify({ version: 2, examplesInitialized: true, bots: [chief, writer] }, null, 2)}\n`;
  writeFileSync(join(legacy.userData, "bots.json"), legacySource);
  const imported = await open(legacy);
  const importedChief = imported.store.get("chief");
  const importedWriter = imported.store.get("writer");
  assert.ok(importedChief && importedWriter);
  assert.deepEqual(
    { ...importedChief },
    {
      ...chiefKept,
      title: "Coordinator",
      access: importedChief.access,
      computerUse: true,
      avatarUrl: null,
      roleMode: "reporter",
    },
  );
  assert.deepEqual(
    { ...importedWriter },
    { ...writerKept, access: importedWriter.access, computerUse: true, avatarUrl: null, roleMode: "builder_reporter" },
  );
  assert.equal("role" in storedAgent(imported.database.path, "chief"), false);
  assert.equal("role" in storedAgent(imported.database.path, "writer"), false);
  assert.equal(readFileSync(join(legacy.userData, "bots.json"), "utf8"), legacySource);
  imported.database.close();
  checks.push(
    "An old bots.json profile with a role key is imported: the role text is the title, no other field is lost",
  );

  for (const roleMode of AGENT_ROLE_MODES)
    assert.deepEqual(parseUpdateAgent({ agentId: ada.id, roleMode }), { agentId: ada.id, roleMode });
  assert.throws(() => parseUpdateAgent({ agentId: ada.id, roleMode: "admin" }), /Invalid role mode/);
  assert.throws(() => parseUpdateAgent({ agentId: ada.id, roleMode: null }), /Invalid role mode/);
  checks.push("IPC accepts only the three roles");

  const reporterText = builderInstruction({ roleMode: "reporter" });
  assert.match(reporterText, /you are the Reporter/);
  assert.match(reporterText, /do not edit project files yourself/);
  assert.match(reporterText, /marion\.ask_coder/);
  const builderText = builderInstruction({ roleMode: "builder" });
  assert.match(builderText, /you are the Builder: you change code and files yourself/);
  assert.match(builderText, /only when the owner asks for one/);
  assert.doesNotMatch(builderText, /Reporter|do not edit project files/);
  const hybridText = builderInstruction({ roleMode: "builder_reporter" });
  assert.equal(builderInstruction({}), hybridText);
  assert.match(hybridText, /Make small or single-track changes yourself/);
  assert.match(hybridText, /send Builders with marion\.ask_coder, one run for each parallel part/);
  assert.match(hybridText, /Review each coder report before you answer/);
  assert.doesNotMatch(hybridText, /do not edit project files/);
  for (const roleMode of AGENT_ROLE_MODES) {
    const local = builderInstruction({ roleMode });
    const cloud = builderInstruction({ roleMode, builderLocation: "cloud" });
    assert.match(local, /Your Builder location is Local/);
    assert.match(local, /location "cloud" and repo/);
    assert.doesNotMatch(local, /Builder location is Cloud/);
    assert.match(cloud, /Your Builder location is Cloud/);
    assert.match(cloud, /do not run a coding CLI on this Mac/);
    assert.doesNotMatch(cloud, /Builder location is Local/);
    assert.match(local, /Never use your own provider's subagent or swarm tools/);
  }
  assert.match(
    builderInstruction({ roleMode: "reporter", builderLocation: "cloud" }),
    /Do not look for a local clone and/,
  );
  assert.match(
    builderInstruction({ roleMode: "builder", builderLocation: "cloud" }),
    /Do not look for a local clone for a Builder and/,
  );
  checks.push("The prompt gives each role its own rule and the correct Builder location");

  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), JSON.stringify({ passed: true, checks }, null, 2));
  process.stdout.write(`PASS ${checks.length} checks\n`);
} finally {
  await rm(root, { recursive: true, force: true });
}
