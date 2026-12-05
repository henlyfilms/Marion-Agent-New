import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { Effect } from "effect";
import type { CoderRunReport, CoderRunStart } from "../src/backend/agent/personal-tools";
import { startWorkRun } from "../src/backend/agent/work-run-cards";
import { spawnCoderProcess } from "../src/main/coder-cli";
import { CoderRelay } from "../src/main/coder-relay";

const OUT = resolve(import.meta.dirname, "../.marion-build/coder-headless-exit-e2e");
const DEADLINE_MS = 30_000;
const root = realpathSync(await mkdtemp(join(tmpdir(), "marion-coder-exit-")));
const bin = join(root, "bin");
const pids = join(root, "pids");
const project = join(root, "project");
const state = join(root, "state");
const trace = join(root, "trace.log");
const modeFile = join(root, "mode");
for (const folder of [bin, pids, project, state]) mkdirSync(folder, { recursive: true });
writeFileSync(trace, "");

const TASK_LAUNCH =
  '{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Task","input":{"description":"Audit the scenes"}}]}}';
const SIGN_IN_RESULT =
  '{"type":"result","subtype":"success","is_error":true,"result":"Invalid API key · Please run /login","session_id":"session-ok"}';
const RESULT = (session: string) =>
  `{"type":"result","subtype":"success","is_error":false,"result":"Done.","session_id":"${session}","usage":{"input_tokens":10,"cache_read_input_tokens":4000,"output_tokens":5}}`;

writeFileSync(
  join(bin, "claude"),
  `#!/bin/sh
printf '%s\\n' "$*" >> "${trace}"
case "$(cat "${modeFile}")" in
  orphan)
    sleep 300 &
    echo $! > "${pids}/orphan-child"
    printf '%s\\n' '${TASK_LAUNCH}'
    printf '%s\\n' '${RESULT("session-orphan")}'
    exit 0 ;;
  hang)
    sleep 300 &
    echo $! > "${pids}/hang-child"
    echo $$ > "${pids}/hang-parent"
    wait ;;
  resume-missing)
    case "$*" in
      *--resume*) printf '%s\n' 'No conversation found with session ID: session-ok' >&2; exit 1 ;;
    esac
    printf '%s\n' '${RESULT("session-ok")}' ;;
  sign-in)
    printf '%s\n' '${SIGN_IN_RESULT}'
    exit 1 ;;
  no-node)
    printf '%s\n' 'env: node: No such file or directory' >&2
    exit 127 ;;
  *)
    printf '%s\\n' '${RESULT("session-ok")}' ;;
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

function pidFile(name: string): number | null {
  const path = join(pids, name);
  if (!existsSync(path)) return null;
  const pid = Number(readFileSync(path, "utf8").trim());
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function invocations(): string[] {
  return readFileSync(trace, "utf8").split("\n").filter(Boolean);
}

function relay(): CoderRelay {
  return new CoderRelay({
    path: join(state, "approvals.json"),
    stateDirectory: state,
    runner: spawnCoderProcess,
    environment: () => ({ PATH: [bin, process.env.PATH ?? ""].join(delimiter) }),
  });
}

function runOf(runId: string, recovery = false): CoderRunStart {
  const card = startWorkRun({
    id: runId,
    kind: "coder",
    provider: "claude",
    model: "claude-opus-5-5",
    effort: "medium",
    title: "Audit the scenes",
    folder: project,
    step: { kind: "start", detail: project },
  });
  return {
    runId,
    agentId: "barry",
    provider: "claude",
    model: "claude-opus-5-5",
    effort: "medium",
    folder: project,
    prompt: "Audit the scenes and fix the loaders.",
    newSession: false,
    label: "Claude Code in project",
    mcpServers: {},
    addDirs: [],
    ...(recovery ? { recovery: { threadId: "thread", turnId: "turn", card, handoff: "Audit the scenes." } } : {}),
  };
}

function start(target: CoderRelay, run: CoderRunStart) {
  let finished: (report: CoderRunReport) => void = () => undefined;
  let ended: () => void = () => undefined;
  const reported = new Promise<CoderRunReport>((done) => {
    finished = done;
  });
  const terminal = new Promise<void>((done) => {
    ended = done;
  });
  return Effect.runPromise(
    target.start(
      run,
      (value) => Effect.sync(() => finished(value)),
      undefined,
      () => ended(),
    ),
  ).then(() => ({ reported, terminal }));
}

function withDeadline<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error(`Timed out waiting for ${what}.`)), DEADLINE_MS);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

try {
  const coder = relay();

  await step("A normal run saves its session, and the next run resumes it", async () => {
    writeFileSync(modeFile, "ok");
    const first = await start(coder, runOf("aaaaaaaaaaaaaaa1"));
    assert.equal((await withDeadline(first.reported, "the first report")).status, "completed");
    const second = await start(coder, runOf("aaaaaaaaaaaaaaa2"));
    await withDeadline(second.reported, "the second report");
    assert.match(invocations().at(-1) ?? "", /--resume session-ok$/u);
    return { invocations: invocations().length };
  });

  await step(
    "An existing session that the signed-in account cannot open is named as such, and the next run starts fresh",
    async () => {
      writeFileSync(modeFile, "resume-missing");
      const lost = await start(coder, runOf("aaaaaaaaaaaaaab1"));
      const failed = await withDeadline(lost.reported, "the lost session report");
      assert.match(invocations().at(-1) ?? "", /--resume session-ok$/u);
      assert.equal(failed.status, "failed");
      assert.match(failed.error ?? "", /not available to the account that is signed in now/u);
      assert.doesNotMatch(failed.error ?? "", /auth login|codex|gemini/iu);
      const fresh = await start(coder, runOf("aaaaaaaaaaaaaab2"));
      assert.equal((await withDeadline(fresh.reported, "the fresh session report")).status, "completed");
      assert.doesNotMatch(invocations().at(-1) ?? "", /--resume/u);
      return { error: failed.error };
    },
  );

  await step(
    "In an existing session a sign-in failure asks for claude auth login, and a Finder PATH failure does not",
    async () => {
      writeFileSync(modeFile, "sign-in");
      const signIn = await start(coder, runOf("aaaaaaaaaaaaaab3"));
      const signInReport = await withDeadline(signIn.reported, "the sign-in report");
      assert.match(invocations().at(-1) ?? "", /--resume session-ok$/u);
      assert.equal(signInReport.status, "failed");
      assert.match(signInReport.error ?? "", /needs a new sign-in.*claude auth login/u);
      writeFileSync(modeFile, "no-node");
      const noNode = await start(coder, runOf("aaaaaaaaaaaaaab4"));
      const noNodeReport = await withDeadline(noNode.reported, "the PATH failure report");
      assert.equal(noNodeReport.status, "failed");
      assert.match(noNodeReport.error ?? "", /not a sign-in problem/u);
      assert.doesNotMatch(noNodeReport.error ?? "", /auth login|codex|gemini/iu);
      return { signIn: signInReport.error, path: noNodeReport.error };
    },
  );

  await step(
    "A premature headless exit with a running subagent ends at once and leaves no orphaned process",
    async () => {
      writeFileSync(modeFile, "orphan");
      const begin = Date.now();
      const run = await start(coder, runOf("aaaaaaaaaaaaaaa3"));
      const finished = await withDeadline(run.reported, "the report of the early exit");
      await withDeadline(run.terminal, "the end of the run");
      const child = await until(() => pidFile("orphan-child"), "the subagent process id");
      await until(() => (alive(child) ? null : true), "the left-behind subagent process to stop");
      assert.equal(finished.status, "completed");
      assert.deepEqual(
        finished.unfinishedSubagents?.map(({ label, state }) => ({ label, state })),
        [{ label: "Audit the scenes", state: "running" }],
      );
      assert.equal(coder.running().length, 0);
      return { elapsedMs: Date.now() - begin, orphanStopped: !alive(child) };
    },
  );

  await step("The next run starts a new session and does not replay the unfinished subagent transcript", async () => {
    writeFileSync(modeFile, "ok");
    const before = invocations().length;
    const run = await start(coder, runOf("aaaaaaaaaaaaaaa4"));
    await withDeadline(run.reported, "the next report");
    const after = invocations();
    assert.equal(after.length, before + 1);
    assert.doesNotMatch(after.at(-1) ?? "", /--resume/u);
    assert.ok(!after.some((line) => line.includes("--resume session-orphan")));
    return { invocations: after.length };
  });

  await step("Stop ends the coder and every process it started, and sends no report", async () => {
    writeFileSync(modeFile, "hang");
    const stopping = relay();
    let reported = false;
    let ended: () => void = () => undefined;
    const terminal = new Promise<void>((done) => {
      ended = done;
    });
    await Effect.runPromise(
      stopping.start(
        runOf("aaaaaaaaaaaaaaa5", true),
        () =>
          Effect.sync(() => {
            reported = true;
          }),
        undefined,
        () => ended(),
      ),
    );
    const parent = await until(() => pidFile("hang-parent"), "the coder process id");
    const child = await until(() => pidFile("hang-child"), "the subagent process id");
    stopping.dispose();
    await withDeadline(terminal, "the stopped run to end");
    await until(() => (alive(parent) || alive(child) ? null : true), "the stopped processes to end");
    assert.equal(reported, false);
    return { parentStopped: !alive(parent), childStopped: !alive(child) };
  });

  await step("Restart restores the interrupted Builder card without running the coder again", async () => {
    const before = invocations().length;
    const restarted = relay();
    await Effect.runPromise(restarted.load());
    const restored: string[] = [];
    const recover = () =>
      restarted.recoverInterrupted(({ recovery }) => Effect.sync(() => void restored.push(recovery.card.id)));
    await Effect.runPromise(recover());
    await Effect.runPromise(recover());
    assert.deepEqual(restored, ["aaaaaaaaaaaaaaa5"]);
    assert.equal(invocations().length, before);
    return { restored, invocations: invocations().length };
  });

  report.passed = true;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}
process.stdout.write(`Coder headless exit E2E passed: ${report.steps.length} steps.\n`);
