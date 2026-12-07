import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { Effect } from "effect";
import type { CoderRunReport, CoderRunStart } from "../src/backend/agent/personal-tools";
import { endWorkRun, startWorkRun } from "../src/backend/agent/work-run-cards";
import { spawnCoderProcess } from "../src/main/coder-cli";
import { CoderRelay } from "../src/main/coder-relay";

const OUT = resolve(import.meta.dirname, "../.marion-build/builder-stop-e2e");
const DEADLINE_MS = 30_000;
const root = realpathSync(await mkdtemp(join(tmpdir(), "marion-builder-stop-")));
const bin = join(root, "bin");
const pids = join(root, "pids");
const project = join(root, "project");
const other = join(root, "other");
const state = join(root, "state");
const modeFile = join(root, "mode");
for (const folder of [bin, pids, project, other, state]) mkdirSync(folder, { recursive: true });

const RESULT =
  '{"type":"result","subtype":"success","is_error":false,"result":"Partial answer.","session_id":"session-stop"}';

writeFileSync(
  join(bin, "claude"),
  `#!/bin/sh
case "$(cat "${modeFile}")" in
  graceful)
    trap 'printf "%s\\n" '"'"'${RESULT}'"'"'; exit 0' TERM
    echo $$ > "${pids}/graceful"
    while true; do sleep 0.05; done ;;
  *)
    sleep 300 &
    echo $! > "${pids}/hang-child"
    echo $$ > "${pids}/hang-parent"
    wait ;;
esac
`,
  { mode: 0o755 },
);

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: { passed: boolean; steps: Step[] } = { passed: false, steps: [] };

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  try {
    const value = await run();
    report.steps.push({ name, passed: true, detail: value });
    return value;
  } catch (error) {
    report.steps.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until<T>(read: () => T | null, what: string): Promise<T> {
  const end = Date.now() + DEADLINE_MS;
  for (;;) {
    const value = read();
    if (value !== null) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}.`);
    await new Promise((done) => setTimeout(done, 25));
  }
}

function withDeadline<T>(promise: Promise<T>, what: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, fail) => setTimeout(() => fail(new Error(`Timed out waiting for ${what}.`)), DEADLINE_MS)),
  ]);
}

function pidFile(name: string): number | null {
  const path = join(pids, name);
  if (!existsSync(path)) return null;
  const pid = Number(readFileSync(path, "utf8").trim());
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function relay(): CoderRelay {
  return new CoderRelay({
    path: join(state, "approvals.json"),
    stateDirectory: state,
    runner: spawnCoderProcess,
    environment: () => ({ PATH: [bin, process.env.PATH ?? ""].join(delimiter) }),
  });
}

function runOf(runId: string, agentId: string, folder = project): CoderRunStart {
  return {
    runId,
    agentId,
    provider: "claude",
    model: "claude-opus-5-5",
    effort: "medium",
    folder,
    prompt: "Audit the scenes and fix the loaders.",
    newSession: false,
    label: "Claude Code in project",
    mcpServers: {},
    addDirs: [],
  };
}

async function start(target: CoderRelay, run: CoderRunStart) {
  let finished: (report: CoderRunReport) => void = () => undefined;
  let ended: () => void = () => undefined;
  const reported = new Promise<CoderRunReport>((done) => {
    finished = done;
  });
  const terminal = new Promise<void>((done) => {
    ended = done;
  });
  await Effect.runPromise(
    target.start(
      run,
      (value) => Effect.sync(() => finished(value)),
      undefined,
      () => ended(),
    ),
  );
  return { reported, terminal };
}

try {
  const builders = relay();
  await Effect.runPromise(builders.load());

  await step("The owner stops a running Builder: it reports stopped and its processes end", async () => {
    writeFileSync(modeFile, "hang");
    const { reported, terminal } = await start(builders, runOf("stop-hang", "barry"));
    const parent = await until(() => pidFile("hang-parent"), "the coder process id");
    const child = await until(() => pidFile("hang-child"), "the child process id");
    assert.equal(builders.stop("barry"), 1);
    const result = await withDeadline(reported, "the stopped report");
    await withDeadline(terminal, "the stopped run to end");
    await until(() => (alive(parent) || alive(child) ? null : true), "the stopped processes to end");
    assert.equal(result.status, "stopped");
    assert.equal(result.error, null);
    assert.equal(builders.running().length, 0);
    return { status: result.status };
  });

  await step("A Builder that exits cleanly on stop still reports stopped, not done", async () => {
    writeFileSync(modeFile, "graceful");
    const { reported } = await start(builders, runOf("stop-graceful", "barry"));
    await until(() => pidFile("graceful"), "the graceful coder process id");
    assert.equal(builders.stop("barry", "stop-graceful"), 1);
    const result = await withDeadline(reported, "the graceful stopped report");
    assert.equal(result.status, "stopped");
    return { status: result.status, text: result.text };
  });

  await step("A Builder that waits for its folder stops at once", async () => {
    writeFileSync(modeFile, "hang");
    const first = await start(builders, runOf("folder-first", "lucy"));
    await until(() => (builders.running().some((run) => run.runId === "folder-first") ? true : null), "first run");
    const second = await start(builders, runOf("folder-second", "lucy"));
    assert.equal(builders.folderBusy(project), true);
    assert.equal(builders.stop("lucy", "folder-second"), 1);
    const queued = await withDeadline(second.reported, "the queued stopped report");
    assert.equal(queued.status, "stopped");
    assert.equal(
      builders.running().some((run) => run.runId === "folder-first"),
      true,
    );
    assert.equal(builders.stop("lucy"), 1);
    const running = await withDeadline(first.reported, "the first stopped report");
    assert.equal(running.status, "stopped");
    return { queued: queued.status, running: running.status };
  });

  await step("Stop only touches the named agent's Builders", async () => {
    writeFileSync(modeFile, "hang");
    const kept = await start(builders, runOf("kept", "nina", other));
    await until(() => (builders.running().some((run) => run.runId === "kept") ? true : null), "kept run");
    assert.equal(builders.stop("barry"), 0);
    assert.equal(
      builders.running().some((run) => run.runId === "kept"),
      true,
    );
    builders.stop("nina");
    const result = await withDeadline(kept.reported, "the kept run report");
    return { status: result.status };
  });

  await step("A stopped card shows the stop step and keeps its start time", async () => {
    const card = startWorkRun({
      id: "card-stop",
      kind: "coder",
      provider: "claude",
      model: "claude-opus-5-5",
      effort: "medium",
      title: "Audit the scenes",
      folder: project,
      step: { kind: "start", detail: project },
    });
    const stoppedAt = new Date(Date.parse(card.startedAt) + 90_000);
    const ended = endWorkRun(card, { status: "stopped", error: null }, stoppedAt);
    assert.equal(ended.status, "stopped");
    assert.equal(ended.startedAt, card.startedAt);
    assert.equal(ended.endedAt, stoppedAt.toISOString());
    assert.equal(ended.steps.at(-1)?.kind, "stop");
    return { startedAt: ended.startedAt, endedAt: ended.endedAt };
  });

  report.passed = true;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}
process.stdout.write(`Builder stop E2E passed: ${report.steps.length} steps.\n`);
