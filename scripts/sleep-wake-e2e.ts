import { setSystemTime } from "bun:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentSummary, Routine } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { type MissionStep, missionCodexSource } from "./mission-fake-codex";
import { browser, OFF_PROVIDERS, prepareFolders, waitFor } from "./teammate-reply-fakes";

const OUT = resolve(import.meta.dirname, "../.marion-build/sleep-wake-e2e");
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const SLEEP_HOURS = 6;
const FAKE_LIMIT_MS = 2_500;

const startedAt = Date.now();
const startedTick = process.hrtime.bigint();
let offset = 0;
const now = () => startedAt + Number((process.hrtime.bigint() - startedTick) / 1_000_000n) + offset;
const setClock = () => setSystemTime(new Date(now()));
setClock();
const tick = setInterval(setClock, 5);

const root = await mkdtemp(join(tmpdir(), "marion-sleep-wake-"));
const { userData, home, fakes } = prepareFolders(root);
const fakeCodex = join(fakes, "codex");
process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.MARION_CODEX_PATH = fakeCodex;
await writeFile(fakeCodex, missionCodexSource(fakes), { mode: 0o755 });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");
const { RoutineWake } = await import("../src/main/routine-wake");

const report: { checks: Array<{ name: string; detail?: unknown }>; passed: boolean; error?: string } = {
  checks: [],
  passed: false,
};
const script: Record<string, MissionStep[]> = {
  night: [{ reply: "Started." }, { reply: "Went on after the sleep." }],
  quota: [{ limitOnce: true, reply: "Ran after the reset." }],
  noon: [{ reply: "Missed routine ran." }],
  dawn: [{ reply: "Run-once routine ran." }],
  edge: [{ reply: "Routine at the wake ran." }],
};

const database = new MarionDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "codex",
  offProviders: OFF_PROVIDERS,
  timezone: () => "UTC",
});

let online = false;
const wake = new RoutineWake({ routines: agents, isOnline: () => online, pollMs: 50, maxWaitMs: HOUR });

function check(name: string, detail?: unknown): void {
  report.checks.push({ name, ...(detail === undefined ? {} : { detail }) });
}

function starts(key: string): number {
  const path = join(fakes, "codex.jsonl");
  if (!existsSync(path)) return 0;
  return readFileSync(path, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line): unknown => JSON.parse(line))
    .filter(isDynamicRecord)
    .filter((entry: DynamicRecord) => entry.key === key && entry.started === true).length;
}

function pause(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

const idle = (agentId: string) =>
  agents
    .listQueue(agentId)
    .deliveries.every((delivery) => !["queued", "starting", "running"].includes(delivery.status));

async function bot(name: string): Promise<AgentSummary> {
  const made = await runCauseEffect(
    agents.createAgent({
      name,
      description: "Works at night.",
      avatarSeed: name.toLowerCase(),
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor(`the first turn of ${name}`, () => idle(made.id));
  return made;
}

function routine(agentId: string, key: string, at: number, missedPolicy: "skip" | "run-once"): Routine {
  return agents.createRoutine({
    agentId,
    name: key,
    instruction: `Write the report. SCRIPT:${key}`,
    active: true,
    timezone: "UTC",
    schedule: { kind: "daily", time: new Date(at).toISOString().slice(11, 16) },
    missedPolicy,
  });
}

try {
  writeFileSync(join(fakes, "script.json"), JSON.stringify(script));
  await runCauseEffect(agents.initialize());
  const lead = await bot("Lead");
  const limited = await bot("Limited");
  const clerk = await bot("Clerk");
  await runCauseEffect(agents.updateAgent({ agentId: limited.id, failoverPolicy: "inherit" }));

  const bedtime = now();
  const edgeAt = Math.floor((bedtime + SLEEP_HOURS * HOUR) / MINUTE) * MINUTE;
  const noon = routine(clerk.id, "noon", bedtime + 2 * HOUR, "skip");
  const dawn = routine(clerk.id, "dawn", bedtime + 3 * HOUR, "run-once");
  const edge = routine(clerk.id, "edge", edgeAt, "skip");

  const mission = await runCauseEffect(
    agents.missions.create({
      agentId: lead.id,
      objective: "Work over the night. SCRIPT:night",
      criteria: ["The night work is done"],
      deadline: new Date(now() + 12 * HOUR).toISOString(),
      budget: { kind: "tokens", limit: 10_000_000 },
    }),
  );
  await runCauseEffect(agents.missions.act({ missionId: mission.id, action: "start" }));
  await waitFor("the mission to wait for its next turn", () => {
    const [current] = agents.missions.list(lead.id);
    return current && current.turns >= 1 && current.nextTurnAt !== null ? true : null;
  });
  await runCauseEffect(agents.sendMessage({ agentId: limited.id, text: "Count the files. SCRIPT:quota" }));
  await waitFor("the usage limit to hold the message", () =>
    agents.getRuntimeSnapshot().usageLimits?.some((limit) => limit.agentId === limited.id) ? true : null,
  );
  assert.deepEqual([starts("night"), starts("quota"), starts("noon"), starts("dawn"), starts("edge")], [1, 1, 0, 0, 0]);

  wake.suspend();
  await pause(FAKE_LIMIT_MS + 200);
  offset += edgeAt + 20_000 - now();
  setClock();
  const slept = now() - bedtime;
  await pause(300);
  assert.deepEqual(
    [starts("night"), starts("quota"), starts("noon"), starts("dawn"), starts("edge")],
    [1, 1, 0, 0, 0],
    "Nothing starts while the Mac sleeps.",
  );
  wake.resume();
  await pause(300);
  assert.equal(starts("night"), 1, "No work starts before the network is back.");
  online = true;
  wake.resume();
  await waitFor("the mission turn after the sleep", () => (starts("night") === 2 ? true : null));
  await waitFor("the held message after the sleep", () => (starts("quota") === 2 ? true : null));
  await waitFor("the run-once routine after the sleep", () => (starts("dawn") === 1 ? true : null));
  await waitFor("the routine that was due at the wake", () => (starts("edge") === 1 ? true : null));
  wake.resume();
  wake.suspend();
  wake.resume();
  await pause(3_000);
  const counts = {
    mission: starts("night"),
    quota: starts("quota"),
    skip: starts("noon"),
    runOnce: starts("dawn"),
    atWake: starts("edge"),
  };
  assert.deepEqual(counts, { mission: 2, quota: 2, skip: 0, runOnce: 1, atWake: 1 });
  check("After a 6 hour sleep the mission, the usage limit and each routine start one time at the wake", {
    sleptMinutes: Math.round(slept / MINUTE),
    starts: counts,
  });

  const runs = (id: string) => agents.listRoutineRuns({ agentId: clerk.id, routineId: id }, true);
  assert.deepEqual(
    runs(noon.id).map((run) => [run.status, run.missed?.count]),
    [["cancelled", 1]],
    "The missed run is in the history and did not run.",
  );
  assert.equal(runs(dawn.id).length, 1);
  assert.equal(runs(edge.id).length, 1);
  const next = agents.listRoutines(clerk.id).find((item) => item.id === noon.id)?.trigger.nextRunAt;
  assert.ok(next && Date.parse(next) > now(), "The skipped routine waits for its next day.");
  check("A routine with the skip rule that was due in the sleep is skipped; one due seconds before the wake runs", {
    missed: runs(noon.id).map((run) => run.missed),
    atWake: runs(edge.id).map((run) => run.status),
    nextRunAt: next,
  });
  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  clearInterval(tick);
  setSystemTime();
  wake.dispose();
  await runCauseEffect(agents.stop()).catch((error: unknown) => {
    process.stderr.write(`Could not stop the agent service: ${String(error)}\n`);
  });
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}
