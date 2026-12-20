import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { app } from "electron";
import type { LaunchedProcess, ProcessLaunchOptions } from "../src/backend/process-launch";
import { keepInBackground } from "../src/main/background-windows";
import { forkProcessLauncherHost, ProcessLauncher, type ProcessLauncherHost } from "../src/main/process-launcher";

keepInBackground();

const reportPath = process.env.PROCESS_LAUNCHER_E2E_REPORT ?? "";
const hostPath = process.env.PROCESS_LAUNCHER_E2E_HOST ?? "";
const SPAWN_SAMPLES = 20;
const LARGE_OUTPUT_BYTES = 5 * 1024 * 1024;

const ECHO_PROGRAM = `
let input = "";
process.stdin.on("data", (chunk) => { input += chunk; process.stdout.write(String(chunk).toUpperCase()); });
process.stdin.on("end", () => { process.stderr.write("stderr:" + input.length); process.exit(7); });
`;
const WAIT_PROGRAM =
  "process.stdout.write('started'); process.stdin.on('end', () => process.exit(0)); process.stdin.resume();";
const LARGE_OUTPUT_PROGRAM = `process.stdout.write(Buffer.alloc(${LARGE_OUTPUT_BYTES}, 97), () => process.exit(0));`;
const EXIT_PROGRAM = "process.stdout.write('again'); process.exit(3);";
const FIRST_BYTE_PROGRAM = "process.stdout.write('x'); process.exit(0);";

function nodeProgram(source: string): ProcessLaunchOptions {
  return {
    command: process.execPath,
    args: ["-e", source],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  };
}

interface Outcome {
  stdout: string;
  stdoutBytes: number;
  stderr: string;
  exit: { code: number | null; signal: NodeJS.Signals | null } | null;
  error: { message: string; code: string | null } | null;
  exitAfterError: boolean;
}

function settle(child: LaunchedProcess, settleAfterErrorMs = 300): Promise<Outcome> {
  const outcome: Outcome = { stdout: "", stdoutBytes: 0, stderr: "", exit: null, error: null, exitAfterError: false };
  child.stdout.on("data", (chunk: Buffer) => {
    outcome.stdoutBytes += chunk.length;
    if (outcome.stdout.length < 4096) outcome.stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    outcome.stderr += chunk.toString();
  });
  return new Promise((resolve) => {
    child.once("exit", (code, signal) => {
      outcome.exit = { code, signal };
      if (outcome.error) outcome.exitAfterError = true;
      resolve(outcome);
    });
    child.once("error", (error) => {
      outcome.error = { message: error.message, code: "code" in error ? String(error.code) : null };
      setTimeout(() => resolve(outcome), settleAfterErrorMs);
    });
  });
}

function firstOutput(child: LaunchedProcess): Promise<void> {
  return new Promise((resolve) => child.stdout.once("data", () => resolve()));
}

function percentile(samples: number[], q: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return Number((sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0).toFixed(3));
}

function summary(samples: number[]) {
  return {
    n: samples.length,
    p50: percentile(samples, 0.5),
    p95: percentile(samples, 0.95),
    max: percentile(samples, 1),
  };
}

async function measureSpawns(start: (options: ProcessLaunchOptions) => LaunchedProcess) {
  const blocking: number[] = [];
  const firstByte: number[] = [];
  for (let index = 0; index < SPAWN_SAMPLES; index += 1) {
    const before = performance.now();
    const child = start(nodeProgram(FIRST_BYTE_PROGRAM));
    blocking.push(performance.now() - before);
    const done = settle(child);
    await firstOutput(child);
    firstByte.push(performance.now() - before);
    await done;
  }
  return { mainThreadBlockingMs: summary(blocking), firstOutputMs: summary(firstByte) };
}

function directSpawn(options: ProcessLaunchOptions): LaunchedProcess {
  return spawn(options.command, [...options.args], {
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
}

async function stalledReader(launcher: ProcessLauncher) {
  const child = launcher.launch(
    nodeProgram(`
    const data = Buffer.alloc(${LARGE_OUTPUT_BYTES}, 120);
    process.stdout.write(data);
    process.stderr.write(data);
  `),
  );
  const expires = Date.now() + 5_000;
  while ((!child.stdout.readableLength || !child.stderr.readableLength) && Date.now() < expires) await delay(10);
  await delay(200);
  const queued = [child.stdout.readableLength, child.stderr.readableLength];
  const result = await settle(child);
  return { queued, bytes: [result.stdoutBytes, result.stderr.length], expected: LARGE_OUTPUT_BYTES };
}

async function tree(launcher: ProcessLauncher) {
  const child = launcher.launch(
    nodeProgram(`
    const { spawn } = require("node:child_process");
    process.on("SIGTERM", () => {});
    const worker = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {});process.stdout.write('ready');setTimeout(() => {}, 15000)"], {stdio:["ignore","pipe","ignore"]});
    worker.stdout.once("data", () => process.stdout.write(process.pid + " " + worker.pid));
    setTimeout(() => process.exit(0), 15000);
  `),
  );
  const done = settle(child);
  const pids = await new Promise<number[]>((resolve, reject) => {
    child.once("error", reject);
    child.stdout.once("data", (chunk) => resolve(String(chunk).split(" ").map(Number)));
  });
  if (pids.length !== 2 || pids.some((pid) => !Number.isSafeInteger(pid) || pid <= 1))
    throw new Error("Missing launcher test child.");
  return { done, pids };
}

async function survivors(pids: number[]): Promise<number[]> {
  const live = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const deadline = Date.now() + 4_000;
  while (pids.some(live) && Date.now() < deadline) await delay(25);
  const remaining = pids.filter(live);
  for (const pid of remaining) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  }
  return remaining;
}

async function pendingOnDispose() {
  const marker = `${reportPath}.started`;
  const commands: string[] = [];
  const exits: Array<(code: number) => void> = [];
  const launcher = new ProcessLauncher(() => ({
    send: (request) => commands.push(request.kind),
    onEvent: () => {},
    onExit: (onExit) => exits.push(onExit),
    kill: () => {},
  }));
  const program = nodeProgram(`require("node:fs").writeFileSync(${JSON.stringify(marker)}, "started")`);
  const first = settle(launcher.launch(program));
  let stopped = false;
  const stopping = launcher.dispose();
  void stopping.then(() => {
    stopped = true;
  });
  const second = settle(launcher.launch(program));
  const outcomes = await Promise.all([first, second]);
  const waitedForExit = !stopped && launcher.dispose() === stopping;
  for (const exit of exits) exit(0);
  await stopping;
  return {
    commands,
    waitedForExit,
    spawned: existsSync(marker),
    errors: outcomes.map((outcome) => outcome.error?.code),
  };
}

async function run() {
  const hosts: ProcessLauncherHost[] = [];
  const launcher = new ProcessLauncher(() => {
    const host = forkProcessLauncherHost(hostPath);
    hosts.push(host);
    return host;
  });

  const echoChild = launcher.launch(nodeProgram(ECHO_PROGRAM));
  const echoDone = settle(echoChild);
  echoChild.stdin.write("hello ");
  echoChild.stdin.end("launcher");
  const echo = await echoDone;

  const waitChild = launcher.launch(nodeProgram(WAIT_PROGRAM));
  const waitDone = settle(waitChild);
  await firstOutput(waitChild);
  const killAccepted = waitChild.kill("SIGTERM");
  const kill = { ...(await waitDone), killAccepted, killedFlag: waitChild.killed };

  const missing = await settle(
    launcher.launch({ command: "/marion-missing/program", args: [], env: { ...process.env } }),
  );

  const large = await settle(launcher.launch(nodeProgram(LARGE_OUTPUT_PROGRAM)));

  const bounded = await stalledReader(launcher);
  const orphan = await tree(launcher);
  hosts.at(-1)?.kill();
  const hostLoss = await orphan.done;
  const afterKill = await survivors(orphan.pids);
  const afterHostLoss = await settle(launcher.launch(nodeProgram(EXIT_PROGRAM)));

  const failingLauncher = new ProcessLauncher(() => {
    throw new Error("host start refused in this test");
  });
  const fallbackChild = failingLauncher.launch(nodeProgram(ECHO_PROGRAM));
  const fallbackDone = settle(fallbackChild);
  fallbackChild.stdin.end("fallback");
  const fallback = await fallbackDone;

  const launcherTiming = await measureSpawns(launcher.launch);
  const directTiming = await measureSpawns(directSpawn);

  const active = await tree(launcher);
  const direct = await tree(failingLauncher);
  await Promise.all([launcher.dispose(), failingLauncher.dispose()]);
  const afterDispose = await survivors([...active.pids, ...direct.pids]);
  await Promise.all([active.done, direct.done]);
  const pending = await pendingOnDispose();

  writeFileSync(
    reportPath,
    JSON.stringify(
      {
        platform: process.platform,
        arch: process.arch,
        electron: process.versions.electron,
        hostStarts: hosts.length,
        echo,
        kill,
        missing,
        large: { ...large, stdout: undefined, expectedBytes: LARGE_OUTPUT_BYTES },
        bounded,
        afterKill,
        afterDispose,
        pending,
        hostLoss,
        afterHostLoss,
        fallback,
        timing: { launcher: launcherTiming, direct: directTiming },
      },
      null,
      2,
    ),
  );
}

if (process.platform === "darwin") app.dock?.hide();
app
  .whenReady()
  .then(run)
  .then(
    () => app.exit(0),
    (error: unknown) => {
      writeFileSync(reportPath, JSON.stringify({ failure: String(error instanceof Error ? error.stack : error) }));
      app.exit(1);
    },
  );
