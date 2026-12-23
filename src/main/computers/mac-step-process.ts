import { type ChildProcess, spawn } from "node:child_process";
import { stat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { MAC_STEP_LIMITS, type MacStepOutcome, type MacStepRequest, type MacStepResult } from "@marion/contracts/ipc";

const TIME_LIMIT_MS = 10 * 60_000;
const END_GRACE_MS = 3_000;
const LAST_OUTPUT_MS = 1_000;
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";
const KEPT_BYTES = MAC_STEP_LIMITS.output * 8;
const PASSED_VARIABLES = [
  "HOME",
  "USER",
  "LOGNAME",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "SSH_AUTH_SOCK",
  "__CF_USER_TEXT_ENCODING",
] as const;

const GUARD = `read -r word && [ "$word" = done ] && exit
kill -s TERM -- "-$1"
sleep 3
kill -s KILL -- "-$1"`;

export interface RunningMacStep {
  ended: Promise<MacStepResult>;
  stop: () => void;
}

type Ending = Pick<MacStepResult, "outcome" | "exitCode">;

function ownShell(): string {
  try {
    return userInfo().shell || "/bin/zsh";
  } catch {
    return "/bin/zsh";
  }
}

function shellEnvironment(shell: string): Record<string, string> {
  const environment: Record<string, string> = { HOME: homedir() };
  for (const name of PASSED_VARIABLES) {
    const value = process.env[name];
    if (value !== undefined) environment[name] = value;
  }
  return { ...environment, SHELL: shell, PATH: SYSTEM_PATH };
}

class OutputEnd {
  #kept: Buffer = Buffer.alloc(0);
  #cut = false;

  readonly add = (chunk: Buffer): void => {
    const all = Buffer.concat([this.#kept, chunk]);
    this.#cut ||= all.length > KEPT_BYTES;
    this.#kept = all.subarray(-KEPT_BYTES);
  };

  read(): Pick<MacStepResult, "output" | "outputCut"> {
    const text = stripVTControlCharacters(this.#kept.toString("utf8")).replaceAll("\0", "");
    return {
      output: text.slice(-MAC_STEP_LIMITS.output).replace(/^[\uDC00-\uDFFF]/u, ""),
      outputCut: this.#cut || text.length > MAC_STEP_LIMITS.output,
    };
  }
}

function signalGroup(leader: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-leader, signal);
  } catch {
    return;
  }
}

function guardGroup(leader: number): () => void {
  const guard = spawn("/bin/sh", ["-c", GUARD, "marion-mac-step", String(leader)], {
    cwd: "/",
    detached: true,
    stdio: ["pipe", "ignore", "ignore"],
    env: { PATH: SYSTEM_PATH },
  });
  guard.on("error", () => undefined);
  guard.stdin.on("error", () => undefined);
  guard.unref();
  return () => guard.stdin.end("done\n");
}

function within(work: Promise<unknown>, ms: number): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, ms);
    void work.then(() => {
      clearTimeout(timer);
      done();
    });
  });
}

async function endGroup(child: ChildProcess, exited: Promise<unknown>, closed: Promise<unknown>): Promise<void> {
  const leader = child.pid;
  if (leader === undefined) return;
  if (child.exitCode === null && child.signalCode === null) {
    signalGroup(leader, "SIGTERM");
    await within(exited, END_GRACE_MS);
  }
  signalGroup(leader, "SIGKILL");
  await within(closed, LAST_OUTPUT_MS);
  child.stdout?.destroy();
  child.stderr?.destroy();
}

const notStarted = (output: string): MacStepResult => ({
  outcome: "not_started",
  exitCode: null,
  output: output.slice(0, MAC_STEP_LIMITS.output),
  outputCut: false,
});

async function runMacStep(
  { command, folder }: Pick<MacStepRequest, "command" | "folder">,
  stopped: Promise<MacStepOutcome>,
  timeLimitMs: number,
): Promise<MacStepResult> {
  const cwd = resolve(folder?.replace(/^~(?=\/|$)/u, () => homedir()) ?? homedir());
  const isFolder = await stat(cwd).then(
    (found) => found.isDirectory(),
    () => false,
  );
  if (!isFolder) return notStarted("This folder is not on the Mac.");
  const shell = ownShell();
  const output = new OutputEnd();
  let child: ChildProcess;
  try {
    child = spawn(shell, ["-l", "-c", command], {
      cwd,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: shellEnvironment(shell),
    });
  } catch (error) {
    return notStarted(error instanceof Error ? error.message : "The command could not start.");
  }
  const release = child.pid === undefined ? null : guardGroup(child.pid);
  child.stdout?.on("data", output.add);
  child.stderr?.on("data", output.add);
  const closed = new Promise<void>((done) => child.once("close", () => done()));
  const exited = new Promise<Ending>((done) => {
    child.once("exit", (exitCode) => done({ outcome: "finished", exitCode }));
    child.once("error", (error) => {
      output.add(Buffer.from(error.message));
      done({ outcome: "not_started", exitCode: null });
    });
  });
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<MacStepOutcome>((done) => {
    timer = setTimeout(() => done("timed_out"), timeLimitMs);
  });
  const cutShort = Promise.race([stopped, timedOut]).then((outcome): Ending => ({ outcome, exitCode: null }));
  const ending = await Promise.race([exited, cutShort]);
  clearTimeout(timer);
  await endGroup(child, exited, closed);
  release?.();
  return { ...ending, ...output.read() };
}

export function startMacStep(
  step: Pick<MacStepRequest, "command" | "folder">,
  timeLimitMs: number = TIME_LIMIT_MS,
): RunningMacStep {
  let stop = () => {};
  const stopped = new Promise<MacStepOutcome>((done) => {
    stop = () => done("stopped");
  });
  return { ended: runMacStep(step, stopped, timeLimitMs), stop: () => stop() };
}
