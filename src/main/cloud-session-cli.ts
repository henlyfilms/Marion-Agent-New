import { type ChildProcess, execFile, spawn } from "node:child_process";
import { Effect } from "effect";
import type { CloudSessionHost } from "../backend/agent/marion-tools";
import { ToolOperationFailed } from "../backend/agent/tool-operation";

const HELP_TIMEOUT_MS = 15_000;
const LAUNCH_TIMEOUT_MS = 120_000;
const OUTPUT_TAIL = 8000;
const REMOTE_TIMEOUT_MS = 10_000;
const GROUP_KILL_GRACE_MS = 5_000;

const CLOUD_URL = /https:\/\/claude\.ai\/code\/(?:session|cse)_[A-Za-z0-9_-]+/u;

export function cloudSessionUrl(text: string): string | null {
  return CLOUD_URL.exec(text)?.[0] ?? null;
}

export function cloudSupportFromHelp(help: string): boolean {
  return /(^|\s)--cloud(\s|,|=|$)/mu.test(help);
}

export function repositoryFromRemote(remote: string): string | null {
  const match = /github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/u.exec(remote.trim());
  return match?.[1] ?? null;
}

export interface CloudSessionProcess {
  help(): Effect.Effect<string, Error>;
  originRemote(folder: string): Effect.Effect<string, Error>;
  launch(folder: string, goal: string): Effect.Effect<string, Error>;
}

function execText(program: string, args: string[], cwd: string | undefined, timeout: number) {
  return Effect.callback<string, Error>((resume) => {
    execFile(program, args, { cwd, timeout, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) resume(Effect.fail(error));
      else resume(Effect.succeed(`${stdout}\n${stderr}`));
    });
  });
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    return;
  }
}

function endProcessGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  signalGroup(child, "SIGTERM");
  const force = setTimeout(() => signalGroup(child, "SIGKILL"), GROUP_KILL_GRACE_MS);
  force.unref();
  child.once("exit", () => {
    signalGroup(child, "SIGKILL");
    clearTimeout(force);
  });
}

export function launchCloudSession(
  program: string,
  args: readonly string[],
  folder: string,
  timeoutMs: number = LAUNCH_TIMEOUT_MS,
): Effect.Effect<string, Error> {
  return Effect.callback<string, Error>((resume) => {
    let output = "";
    let done = false;
    const child = spawn(program, [...args], { cwd: folder, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const finish = (effect: Effect.Effect<string, Error>) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      endProcessGroup(child);
      resume(effect);
    };
    const timer = setTimeout(
      () => finish(Effect.fail(new Error("The Claude CLI gave no cloud session link in 2 minutes."))),
      timeoutMs,
    );
    const read = (chunk: string) => {
      output = (output + chunk).slice(-OUTPUT_TAIL);
      const url = cloudSessionUrl(output);
      if (url) finish(Effect.succeed(url));
    };
    child.stdout?.setEncoding("utf8").on("data", read);
    child.stderr?.setEncoding("utf8").on("data", read);
    child.once("error", (error) => finish(Effect.fail(error)));
    child.once("close", (code) => {
      const url = cloudSessionUrl(output);
      finish(
        url
          ? Effect.succeed(url)
          : Effect.fail(new Error(output.trim().split("\n").at(-1) || `The Claude CLI ended with code ${code}.`)),
      );
    });
    return Effect.sync(() => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      endProcessGroup(child);
    });
  });
}

export const claudeCloudProcess: CloudSessionProcess = {
  help: () => execText("claude", ["--help"], undefined, HELP_TIMEOUT_MS),
  originRemote: (folder) => execText("git", ["remote", "get-url", "origin"], folder, REMOTE_TIMEOUT_MS),
  launch: (folder, goal) => launchCloudSession("claude", ["--cloud", goal], folder),
};

export function cloudSessionHost(cli: CloudSessionProcess): CloudSessionHost {
  let support: { supported: boolean; reason: string | null } | null = null;
  const failed = (message: string) => new ToolOperationFailed({ cause: new Error(message) });
  return {
    supported: () =>
      support
        ? Effect.succeed(support)
        : cli.help().pipe(
            Effect.map((help) =>
              cloudSupportFromHelp(help)
                ? { supported: true, reason: null }
                : { supported: false, reason: "this version has no --cloud option" },
            ),
            Effect.catch(() => Effect.succeed({ supported: false, reason: "the Claude CLI is not installed" })),
            Effect.tap((found) =>
              Effect.sync(() => {
                if (found.supported) support = found;
              }),
            ),
          ),
    launch: ({ folder, goal, repo }) =>
      Effect.gen(function* () {
        if (repo !== null) {
          const remote = yield* cli
            .originRemote(folder)
            .pipe(Effect.mapError(() => failed(`${folder} is not a git clone with an origin remote.`)));
          const found = repositoryFromRemote(remote);
          if (found?.toLowerCase() !== repo.toLowerCase())
            return yield* failed(`${folder} is a clone of ${found ?? "another repository"}, not ${repo}.`);
        }
        const url = yield* cli.launch(folder, goal).pipe(Effect.mapError((error) => failed(error.message)));
        return { url };
      }),
  };
}
