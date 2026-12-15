import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { KeepAwake } from "../src/main/keep-awake";
import {
  browser,
  FakeBuilders,
  fakeCodexSource,
  OFF_PROVIDERS,
  prepareFolders,
  type ScriptStep,
  waitFor,
  writeScript,
} from "./teammate-reply-fakes";

const OUT = resolve(import.meta.dirname, "../.marion-build/keep-awake-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-keep-awake-"));
const { userData, home, fakes } = prepareFolders(root);
const fakeCodex = join(fakes, "codex");
process.env.HOME = home;
process.env.CODEX_HOME = join(home, ".codex");
process.env.MARION_CODEX_PATH = fakeCodex;
await writeFile(fakeCodex, fakeCodexSource(fakes), { mode: 0o755 });

const { AgentService } = await import("../src/backend/agent-service");
const { AgentStore } = await import("../src/backend/agent-store");
const { runCauseEffect } = await import("../src/backend/effect-boundary");
const { MailboxStore } = await import("../src/backend/mailbox-store");
const { MarionDatabase } = await import("../src/backend/marion-database");

const report: { checks: Array<{ name: string; detail?: unknown }>; passed: boolean; error?: string } = {
  checks: [],
  passed: false,
};
const script: Record<string, ScriptStep[]> = {};
const builders = new FakeBuilders();
const database = new MarionDatabase(userData);
const store = new AgentStore(userData, home, database);
const mailbox = new MailboxStore(userData, store.sharedRoot, store.database);
const agents = new AgentService({
  store,
  mailbox,
  browser,
  preferredProvider: "codex",
  offProviders: OFF_PROVIDERS,
  personalTools: builders.host,
});

const blockers: Array<{ id: number; stopped: boolean }> = [];
const keepAwake = new KeepAwake({
  enabled: () => false,
  agentsWorking: () => agents.hasActiveWork().length > 0,
  onBatteryToo: () => false,
  onBattery: () => false,
  start: () => {
    blockers.push({ id: blockers.length + 1, stopped: false });
    return blockers.length;
  },
  stop: (id) => {
    const blocker = blockers.find((item) => item.id === id);
    if (blocker) blocker.stopped = true;
  },
  log: () => {},
});
const held = () => blockers.some((blocker) => !blocker.stopped);
const ended = (status: string) => !["queued", "starting", "running"].includes(status);
const idle = (agentId: string) => agents.listQueue(agentId).deliveries.every((delivery) => ended(delivery.status));

function check(name: string, passed: boolean, detail?: unknown) {
  assert.ok(passed, `${name}: ${JSON.stringify(detail ?? null)}`);
  report.checks.push({ name, ...(detail === undefined ? {} : { detail }) });
}

function syncAndRead() {
  keepAwake.sync();
  return { reasons: agents.hasActiveWork(), restart: agents.workBeforeRestart(), held: held() };
}

async function say(agentId: string, key: string, steps: ScriptStep[]) {
  script[key] = steps;
  writeScript(fakes, script);
  await runCauseEffect(agents.sendMessage({ agentId, text: `SCRIPT:${key}` }));
  await waitFor(`the ${key} turn to end`, () => idle(agentId));
}

function utcParts(at: Date) {
  const iso = at.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

try {
  writeScript(fakes, script);
  await runCauseEffect(agents.initialize());
  const agent = await runCauseEffect(
    agents.createAgent({
      name: "Night",
      description: "Checks that the computer stays awake.",
      avatarSeed: "night",
      avatarHue: null,
      initialMessage: "Hello.",
    }),
  );
  await waitFor("the first turn to end", () => idle(agent.id));
  const folder = agents.listAgents().find((item) => item.id === agent.id)?.workspacePath;
  assert.ok(folder);

  let state = syncAndRead();
  check("Idle: no reason and no power blocker", state.reasons.length === 0 && !state.held, state);

  await say(agent.id, "builder", [
    {
      calls: [{ tool: "ask_coder", arguments: { provider: "codex", folder, prompt: "Fix the overnight bug." } }],
      reply: "Started a Builder.",
    },
  ]);
  const [runId] = await waitFor("the Builder to run", () => builders.host.coder.running().map((run) => run.runId));
  state = syncAndRead();
  check(
    "A running Builder after the bot's turn ended keeps the computer awake and blocks a restart",
    state.reasons.includes("builder-run") && state.held && state.restart.includes("builder-run"),
    state,
  );
  await builders.finish(runId ?? "", "completed", "Done.");
  await waitFor("the report turn to end", () => idle(agent.id));
  state = syncAndRead();
  check("The power blocker is released when the Builder ends", state.reasons.length === 0 && !state.held, state);

  agents.createRoutine({
    agentId: agent.id,
    name: "Build watch",
    instruction: "Look at the build.",
    active: false,
    timezone: "UTC",
    schedule: { kind: "daily", time: "12:00" },
  });
  await say(agent.id, "wait", [
    { calls: [{ tool: "await_event", arguments: { note: "Wait for the overnight build." } }], reply: "I wait." },
  ]);
  const wait = agents.listWaits(agent.id).waits.find((item) => item.wokenAt === null);
  assert.ok(wait, "The agent has an open wait.");
  state = syncAndRead();
  check(
    "An open agent wait keeps the computer awake but does not block an update restart",
    state.reasons.includes("agent-wait") && state.held && !state.restart.includes("agent-wait"),
    state,
  );
  agents.cancelWait(agent.id, wait.id);
  state = syncAndRead();
  check("The power blocker is released when the wait is closed", state.reasons.length === 0 && !state.held, state);

  const now = Date.now();
  const soon = utcParts(new Date(now + 20 * 60_000));
  const routine = agents.createRoutine({
    agentId: agent.id,
    name: "Overnight report",
    instruction: "Report the night.",
    active: true,
    timezone: "UTC",
    schedule: { kind: "once", ...soon },
  });
  const later = agents.hasActiveWork(now);
  const near = agents.hasActiveWork(now + 6 * 60_000);
  check(
    "A routine due within 15 minutes keeps the computer awake; one due later does not; neither blocks a restart",
    !later.includes("routine-due") &&
      near.includes("routine-due") &&
      !agents.workBeforeRestart().includes("routine-due"),
    { later, near },
  );
  agents.updateRoutine({ agentId: agent.id, routineId: routine.id, active: false });
  check(
    "A paused routine no longer keeps the computer awake",
    !agents.hasActiveWork(now + 6 * 60_000).includes("routine-due"),
  );

  let missionActive = true;
  const remove = agents.addActiveWork("overnight-mission", { active: () => missionActive, blocksRestart: false });
  state = syncAndRead();
  check(
    "Another module can add an active-work reason that keeps the computer awake",
    state.reasons.includes("overnight-mission") && state.held && !state.restart.includes("overnight-mission"),
    state,
  );
  missionActive = false;
  state = syncAndRead();
  check("The added reason releases the power blocker when it ends", !state.held, state);
  remove();

  const night = agents.createRoutine({
    agentId: agent.id,
    name: "Nightly check",
    instruction: "Check the night.",
    active: true,
    timezone: "UTC",
    schedule: { kind: "daily", time: "23:30" },
  });
  const day = agents.createRoutine({
    agentId: agent.id,
    name: "Morning check",
    instruction: "Check the morning.",
    active: true,
    timezone: "UTC",
    schedule: { kind: "daily", time: "09:00" },
  });
  const chosen = agents.createRoutine({
    agentId: agent.id,
    name: "Chosen policy",
    instruction: "Check.",
    active: true,
    timezone: "UTC",
    schedule: { kind: "daily", time: "02:00" },
    missedPolicy: "skip",
  });
  const moved = agents.updateRoutine({
    agentId: agent.id,
    routineId: day.id,
    schedule: { kind: "daily", time: "01:00" },
  });
  check(
    "A new night-time routine runs once after a missed time; a day routine, an explicit choice and an old routine keep their value",
    night.missedPolicy === "run-once" &&
      day.missedPolicy === "skip" &&
      chosen.missedPolicy === "skip" &&
      moved.missedPolicy === "skip",
    { night: night.missedPolicy, day: day.missedPolicy, chosen: chosen.missedPolicy, moved: moved.missedPolicy },
  );

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
} finally {
  keepAwake.dispose();
  await runCauseEffect(agents.stop()).catch(() => {});
  database.close();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.passed) process.exitCode = 1;
}
