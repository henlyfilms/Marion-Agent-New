import { type ChildProcess, execFile, spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { sourceText } from "@marion/i18n/source";
import { Effect } from "effect";
import { CloudLaunchFailed, type CloudSessionHost } from "../backend/agent/personal-tools";
import { type ClaudeCliInfo, CodexCliError, cliPathEnvironment, resolveClaudeCli } from "../backend/cli";

const HELP_TIMEOUT_MS = 15_000;
const LAUNCH_TIMEOUT_MS = 120_000;
const OUTPUT_TAIL = 8000;
const REMOTE_TIMEOUT_MS = 10_000;
const GROUP_KILL_GRACE_MS = 5_000;

const ESCAPE = String.fromCharCode(27);
const CURSOR_FORWARD = new RegExp(`${ESCAPE}\\[(\\d*)C`, "gu");
const CURSOR_FORWARD_LIMIT = 200;
const MEANINGFUL = /[\p{L}\p{N}]/u;
const TRUST_PROMPTS = [
  "doyoutrustthefilesinthisfolder",
  "beabletoread,edit,andexecutefileshere",
  "isthisaprojectyoucreatedoroneyoutrust",
];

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

export function terminalText(raw: string): string {
  const spaced = raw.replace(CURSOR_FORWARD, (_match, count: string) =>
    " ".repeat(Math.min(Number(count || "1"), CURSOR_FORWARD_LIMIT)),
  );
  return stripVTControlCharacters(spaced);
}

export function lastTerminalLine(raw: string): string | null {
  const lines = terminalText(raw)
    .split(/\r\n|\r|\n/u)
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter((line) => MEANINGFUL.test(line));
  return lines.at(-1) ?? null;
}

export function asksFolderTrust(raw: string): boolean {
  const compact = terminalText(raw)
    .replace(/[\s\u2019']+/gu, "")
    .toLowerCase();
  return TRUST_PROMPTS.some((prompt) => compact.includes(prompt.replaceAll("'", "")));
}

export interface CloudSessionProcess {
  help(): Effect.Effect<string, CloudLaunchFailed>;
  originRemote(folder: string): Effect.Effect<string, Error>;
  launch(folder: string, goal: string): Effect.Effect<string, CloudLaunchFailed>;
}

function execText(program: string, args: string[], cwd: string | undefined, timeout: number, env = process.env) {
  return Effect.callback<string, Error>((resume) => {
    execFile(program, args, { cwd, env, timeout, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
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

function launchFailure(detail: string, retryable = true): CloudLaunchFailed {
  return new CloudLaunchFailed({ detail, retryable });
}

export function launchCloudSession(
  program: string,
  args: readonly string[],
  folder: string,
  timeoutMs: number = LAUNCH_TIMEOUT_MS,
  env = process.env,
): Effect.Effect<string, CloudLaunchFailed> {
  return Effect.callback<string, CloudLaunchFailed>((resume) => {
    let output = "";
    let done = false;
    let trustAnswered = false;
    const child = spawn(program, [...args], { cwd: folder, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    child.stdin?.on("error", () => undefined);
    const finish = (effect: Effect.Effect<string, CloudLaunchFailed>) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      endProcessGroup(child);
      resume(effect);
    };
    const timer = setTimeout(
      () => finish(Effect.fail(launchFailure("The Claude CLI gave no cloud session link in 2 minutes."))),
      timeoutMs,
    );
    const read = (chunk: string) => {
      output = (output + chunk).slice(-OUTPUT_TAIL);
      const url = cloudSessionUrl(terminalText(output));
      if (url) finish(Effect.succeed(url));
      else if (asksFolderTrust(output)) {
        if (trustAnswered) {
          finish(Effect.fail(launchFailure(sourceText("error.agent.cloudFolderNotTrusted", { folder }), false)));
          return;
        }
        trustAnswered = true;
        output = "";
        child.stdin?.write("\r");
      }
    };
    child.stdout?.setEncoding("utf8").on("data", read);
    child.stderr?.setEncoding("utf8").on("data", read);
    child.once("error", (error) => finish(Effect.fail(launchFailure(error.message))));
    child.once("close", (code) => {
      const url = cloudSessionUrl(terminalText(output));
      finish(
        url
          ? Effect.succeed(url)
          : asksFolderTrust(output)
            ? Effect.fail(launchFailure(sourceText("error.agent.cloudFolderNotTrusted", { folder }), false))
            : Effect.fail(launchFailure(lastTerminalLine(output) ?? `The Claude CLI ended with code ${code}.`)),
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

export function createClaudeCloudProcess(
  resolveCli = resolveClaudeCli,
  verifyCloudAuto: (cli: ClaudeCliInfo) => boolean = () => false,
): CloudSessionProcess {
  const cloudCli = Effect.fn("ClaudeCloudProcess.cloudCli")(function* () {
    const cli = yield* resolveCli().pipe(
      Effect.mapError(({ cause }) =>
        launchFailure(
          cause instanceof CodexCliError ? cause.message : sourceText("error.provider.claudeNotStartedHint"),
          false,
        ),
      ),
    );
    const env = { ...process.env, ...cliPathEnvironment(cli) };
    const help = yield* execText(cli.executable, ["--help"], undefined, HELP_TIMEOUT_MS, env).pipe(
      Effect.mapError(() => launchFailure(sourceText("error.agent.cloudCliHelpFailed"), false)),
    );
    if (cloudSupportFromHelp(help) && !verifyCloudAuto(cli)) {
      return yield* launchFailure(sourceText("error.agent.cloudAutoUnverified"), false);
    }
    return { cli, env, help };
  });
  return {
    help: () => cloudCli().pipe(Effect.map(({ help }) => help)),
    originRemote: (folder) => execText("git", ["remote", "get-url", "origin"], folder, REMOTE_TIMEOUT_MS),
    launch: (folder, goal) =>
      Effect.gen(function* () {
        const { cli, env, help } = yield* cloudCli();
        if (!cloudSupportFromHelp(help)) {
          return yield* launchFailure(sourceText("error.agent.cloudCliUnsupported"), false);
        }
        return yield* launchCloudSession(
          cli.executable,
          ["--permission-mode", "auto", "--cloud", goal],
          folder,
          LAUNCH_TIMEOUT_MS,
          env,
        );
      }),
  };
}

export const claudeCloudProcess = createClaudeCloudProcess();

export function cloudSessionHost(cli: CloudSessionProcess): CloudSessionHost {
  const failed = (message: string) => launchFailure(message);
  return {
    supported: () =>
      cli.help().pipe(
        Effect.map((help) =>
          cloudSupportFromHelp(help)
            ? { supported: true, reason: null }
            : { supported: false, reason: sourceText("error.agent.cloudCliUnsupported") },
        ),
        Effect.catch((failure) => Effect.succeed({ supported: false, reason: failure.detail })),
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
        const url = yield* cli.launch(folder, goal);
        return { url };
      }),
  };
}
