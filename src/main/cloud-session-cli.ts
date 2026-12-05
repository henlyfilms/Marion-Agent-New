import { type ChildProcess, execFile, spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { sourceText } from "@marion/i18n/source";
import { Effect } from "effect";
import { CLAUDE_CLOUD_SETTINGS, CloudLaunchFailed, type CloudSessionHost } from "../backend/agent/personal-tools";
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
  const match =
    /^(?:git@github\.com:|(?:https:\/\/|ssh:\/\/git@)github\.com\/)([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/iu.exec(
      remote.trim(),
    );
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

type CloudVerification = "verified" | "repo-unverified" | "settings-unverified" | "unverified";
type CloudLaunchTarget = { folder: string; repo: string; settings: typeof CLAUDE_CLOUD_SETTINGS };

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

export function createClaudeCloudHost(
  resolveCli = resolveClaudeCli,
  verifyCloud: (cli: ClaudeCliInfo, target: CloudLaunchTarget) => Effect.Effect<CloudVerification> = () =>
    Effect.succeed("unverified"),
): CloudSessionHost {
  const preflight = Effect.fn("ClaudeCloudHost.preflight")(function* ({
    folder,
    repo,
  }: {
    folder: string;
    repo: string | null;
  }) {
    const cli = yield* resolveCli().pipe(
      Effect.mapError(({ cause }) =>
        launchFailure(
          cause instanceof CodexCliError
            ? cause.code === "missing"
              ? sourceText("error.agent.cloudCliMissing")
              : cause.message
            : sourceText("error.provider.claudeNotStartedHint"),
          false,
        ),
      ),
    );
    const env = { ...process.env, ...cliPathEnvironment(cli) };
    const help = yield* execText(cli.executable, ["--help"], undefined, HELP_TIMEOUT_MS, env).pipe(
      Effect.mapError(() => launchFailure(sourceText("error.agent.cloudCliHelpFailed"), false)),
    );
    if (!cloudSupportFromHelp(help)) {
      return yield* launchFailure(sourceText("error.agent.cloudCliUnsupported"), false);
    }
    if (repo === null) {
      return yield* launchFailure(sourceText("error.agent.cloudRepoRequired"), false);
    }
    const remote = yield* execText("git", ["remote", "get-url", "origin"], folder, REMOTE_TIMEOUT_MS).pipe(
      Effect.mapError(() => launchFailure(sourceText("error.agent.cloudRepoOriginMissing", { repo }), false)),
    );
    if (repositoryFromRemote(remote)?.toLowerCase() !== repo.toLowerCase()) {
      return yield* launchFailure(sourceText("error.agent.cloudRepoMismatch", { repo }), false);
    }
    const verification = yield* verifyCloud(cli, { folder, repo, settings: CLAUDE_CLOUD_SETTINGS });
    if (verification === "repo-unverified") {
      return yield* launchFailure(sourceText("error.agent.cloudRepoAccessUnverified", { repo }), false);
    }
    if (verification === "settings-unverified") {
      return yield* launchFailure(sourceText("error.agent.cloudSettingsUnverified"), false);
    }
    if (verification !== "verified") {
      return yield* launchFailure(sourceText("error.agent.cloudLaunchUnverified", { repo }), false);
    }
    return { cli, env };
  });

  return {
    preflight: (target) => preflight(target).pipe(Effect.asVoid),
    launch: ({ folder, repo, goal }) =>
      Effect.gen(function* () {
        const { cli, env } = yield* preflight({ folder, repo });
        const { permissionMode, model, effort } = CLAUDE_CLOUD_SETTINGS;
        const url = yield* launchCloudSession(
          cli.executable,
          ["--permission-mode", permissionMode, "--model", model, "--effort", effort, "--cloud", goal],
          folder,
          LAUNCH_TIMEOUT_MS,
          env,
        );
        return { url };
      }),
  };
}
