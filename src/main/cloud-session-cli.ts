import { execFile, spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { Effect } from "effect";
import {
  CLAUDE_CLOUD_SETTINGS,
  CloudLaunchFailed,
  type CloudLaunchPlan,
  type CloudSessionHost,
} from "../backend/agent/personal-tools";
import { type ClaudeCliInfo, CodexCliError, cliPathEnvironment, resolveClaudeCli } from "../backend/cli";
import {
  type ClaudeCliFailureKind,
  classifyClaudeCliFailure,
  classifyClaudeSpawnError,
  claudeCliFailureText,
} from "./claude-cli-failure";
import { endProcessGroup } from "./process-group";

const HELP_TIMEOUT_MS = 15_000;
const LAUNCH_TIMEOUT_MS = 120_000;
const OUTPUT_TAIL = 8000;
const REMOTE_TIMEOUT_MS = 10_000;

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

const GITHUB_REPOSITORY_PATH = /^\/?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/u;

const GITHUB_REMOTE_PROTOCOLS: ReadonlySet<string> = new Set(["https:", "http:", "ssh:", "git+ssh:"]);

function githubRemotePath(remote: string): string | null {
  const scp = /^git@github\.com:(.*)$/iu.exec(remote);
  if (scp) return scp[1] ?? null;
  const url = URL.parse(remote);
  if (url === null || !GITHUB_REMOTE_PROTOCOLS.has(url.protocol)) return null;
  return url.hostname.toLowerCase() === "github.com" ? url.pathname : null;
}

export function repositoryFromRemote(remote: string): string | null {
  const path = githubRemotePath(remote.trim());
  return path === null ? null : (GITHUB_REPOSITORY_PATH.exec(path)?.[1] ?? null);
}

function terminalText(raw: string): string {
  const spaced = raw.replace(CURSOR_FORWARD, (_match, count: string) =>
    " ".repeat(Math.min(Number(count || "1"), CURSOR_FORWARD_LIMIT)),
  );
  return stripVTControlCharacters(spaced);
}

function lastTerminalLine(raw: string): string | null {
  const lines = terminalText(raw)
    .split(/\r\n|\r|\n/u)
    .map((line) => line.replace(/\s+/gu, " ").trim())
    .filter((line) => MEANINGFUL.test(line));
  return lines.at(-1) ?? null;
}

function asksFolderTrust(raw: string): boolean {
  const compact = terminalText(raw)
    .replace(/[\s\u2019']+/gu, "")
    .toLowerCase();
  return TRUST_PROMPTS.some((prompt) => compact.includes(prompt.replaceAll("'", "")));
}

function execText(program: string, args: string[], cwd: string | undefined, timeout: number, env: NodeJS.ProcessEnv) {
  return Effect.callback<string, Error>((resume) => {
    execFile(program, args, { cwd, env, timeout, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) resume(Effect.fail(new Error(`${error.message}\n${stdout}\n${stderr}`)));
      else resume(Effect.succeed(`${stdout}\n${stderr}`));
    });
  });
}

function launchFailure(detail: string, retryable = true): CloudLaunchFailed {
  return new CloudLaunchFailed({ detail, retryable });
}

function classifiedLaunchFailure(kind: ClaudeCliFailureKind, raw: string, program: string): CloudLaunchFailed {
  return launchFailure(claudeCliFailureText(kind, raw, program), kind === "other");
}

function commandName(program: string): string {
  return program.split(/[\\/]/u).at(-1) || "claude";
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
    child.once("error", (error) =>
      finish(
        Effect.fail(classifiedLaunchFailure(classifyClaudeSpawnError(error), error.message, commandName(program))),
      ),
    );
    child.once("close", (code) => {
      const url = cloudSessionUrl(terminalText(output));
      finish(
        url
          ? Effect.succeed(url)
          : asksFolderTrust(output)
            ? Effect.fail(launchFailure(sourceText("error.agent.cloudFolderNotTrusted", { folder }), false))
            : Effect.fail(
                classifiedLaunchFailure(
                  classifyClaudeCliFailure({ text: terminalText(output), exitCode: code }),
                  lastTerminalLine(output) ?? `The Claude CLI ended with code ${code}.`,
                  commandName(program),
                ),
              ),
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

export function cloudSettingsSupportedFromHelp(help: string): boolean {
  const permission = /--permission-mode\b[^\n]*(?:\n(?!\s*--)[^\n]*)*/u.exec(help)?.[0] ?? "";
  return /"auto"|\bauto\b/u.test(permission) && /(^|\s)--model\s/mu.test(help) && /(^|\s)--effort\s/mu.test(help);
}

export type CloudAuthReading =
  | { kind: "signed-in" }
  | { kind: "signed-out" }
  | { kind: "other-provider"; provider: string }
  | { kind: "unknown" };

function jsonObjectIn(output: string) {
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(output.slice(start, end + 1));
    return isDynamicRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function cloudAuthFromStatus(output: string): CloudAuthReading {
  const status = jsonObjectIn(output);
  if (status === null || !("loggedIn" in status)) return { kind: "unknown" };
  if (status.loggedIn !== true) return { kind: "signed-out" };
  const provider = typeof status.apiProvider === "string" ? status.apiProvider : null;
  if (provider !== null && provider !== "firstParty") return { kind: "other-provider", provider };
  return { kind: "signed-in" };
}

export function autoModeConfigReadable(output: string): boolean {
  return jsonObjectIn(output) !== null;
}

export function managedCheckoutFolder(root: string, repo: string): string {
  const [owner = "", name = ""] = repo.toLowerCase().split("/");
  return join(root, `${owner}__${name}`);
}

type CommandRunner = (
  program: string,
  args: readonly string[],
  cwd: string | undefined,
  timeout: number,
  env: NodeJS.ProcessEnv,
) => Effect.Effect<string, Error>;

type CloudSpawner = (
  program: string,
  args: readonly string[],
  folder: string,
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
) => Effect.Effect<string, CloudLaunchFailed>;

export interface ClaudeCloudHostOptions {
  resolveCli?: (input?: { bundledExecutable?: string | null }) => Effect.Effect<ClaudeCliInfo, unknown>;
  run?: CommandRunner;
  spawnCloud?: CloudSpawner;
  gitEnvironment?: () => Record<string, string>;
  checkoutRoot?: string | null;
}

interface CloudPreflightReady {
  plan: CloudLaunchPlan;
  cli: ClaudeCliInfo;
  env: NodeJS.ProcessEnv;
}

const CLONE_TIMEOUT_MS = 180_000;

function cliFailureText(cause: unknown): string {
  const inner = typeof cause === "object" && cause !== null && "cause" in cause ? cause.cause : cause;
  if (inner instanceof CodexCliError)
    return inner.code === "missing" ? sourceText("error.agent.cloudCliMissing") : inner.message;
  return sourceText("error.agent.cloudCliMissing");
}

export function createClaudeCloudHost(options: ClaudeCloudHostOptions = {}): CloudSessionHost {
  const resolveCli = options.resolveCli ?? ((input) => resolveClaudeCli(input));
  const run: CommandRunner =
    options.run ?? ((program, args, cwd, timeout, env) => execText(program, [...args], cwd, timeout, env));
  const spawnCloud: CloudSpawner = options.spawnCloud ?? launchCloudSession;
  const gitEnvironment = options.gitEnvironment ?? (() => ({}));
  const checkoutRoot = options.checkoutRoot ?? null;

  const cloudCli = Effect.fn("ClaudeCloudHost.cloudCli")(function* () {
    let lastFailure: CloudLaunchFailed | null = null;
    for (const input of [{ bundledExecutable: null }, undefined] as const) {
      const resolved = yield* Effect.result(resolveCli(input));
      if (resolved._tag === "Failure") {
        lastFailure ??= launchFailure(cliFailureText(resolved.failure), false);
        continue;
      }
      const cli = resolved.success;
      const env: NodeJS.ProcessEnv = { ...process.env, ...cliPathEnvironment(cli) };
      const help = yield* Effect.result(run(cli.executable, ["--help"], undefined, HELP_TIMEOUT_MS, env));
      if (help._tag === "Failure") {
        const kind = classifyClaudeCliFailure({ text: help.failure.message });
        lastFailure =
          kind === "discovery"
            ? classifiedLaunchFailure(kind, help.failure.message, commandName(cli.executable))
            : launchFailure(sourceText("error.agent.cloudCliHelpFailed"), false);
        continue;
      }
      if (!cloudSupportFromHelp(help.success)) {
        lastFailure = launchFailure(sourceText("error.agent.cloudCliUnsupported"), false);
        continue;
      }
      if (!cloudSettingsSupportedFromHelp(help.success)) {
        lastFailure = launchFailure(sourceText("error.agent.cloudSettingsUnverified"), false);
        continue;
      }
      return { cli, env };
    }
    return yield* lastFailure ?? launchFailure(sourceText("error.agent.cloudCliMissing"), false);
  });

  const checkAccount = Effect.fn("ClaudeCloudHost.checkAccount")(function* (
    cli: ClaudeCliInfo,
    env: NodeJS.ProcessEnv,
  ) {
    const status = yield* run(cli.executable, ["auth", "status", "--json"], undefined, HELP_TIMEOUT_MS, env).pipe(
      Effect.catch((error) =>
        classifyClaudeCliFailure({ text: error.message }) === "discovery"
          ? Effect.fail(classifiedLaunchFailure("discovery", error.message, commandName(cli.executable)))
          : Effect.succeed(error.message),
      ),
    );
    const auth = cloudAuthFromStatus(status);
    if (auth.kind === "signed-out") return yield* launchFailure(sourceText("error.agent.cloudSignedOut"), false);
    if (auth.kind === "other-provider")
      return yield* launchFailure(
        sourceText("error.agent.cloudAccountUnsupported", { provider: auth.provider }),
        false,
      );
    if (auth.kind === "unknown") {
      const kind = classifyClaudeCliFailure({ text: status });
      return yield* kind === "policy" || kind === "auth"
        ? classifiedLaunchFailure(kind, status, commandName(cli.executable))
        : launchFailure(sourceText("error.agent.cloudAuthUnverified"), false);
    }
    const autoMode = yield* run(cli.executable, ["auto-mode", "config"], undefined, HELP_TIMEOUT_MS, env).pipe(
      Effect.catch(() => Effect.succeed("")),
    );
    if (!autoModeConfigReadable(autoMode))
      return yield* launchFailure(sourceText("error.agent.cloudAutoModeUnavailable"), false);
  });

  const originRepository = Effect.fn("ClaudeCloudHost.originRepository")(function* (
    folder: string,
    env: NodeJS.ProcessEnv,
    repo: string | null,
  ) {
    const remote = yield* run("git", ["config", "--get", "remote.origin.url"], folder, REMOTE_TIMEOUT_MS, env).pipe(
      Effect.mapError(() =>
        launchFailure(
          repo
            ? sourceText("error.agent.cloudRepoOriginMissing", { repo })
            : sourceText("error.agent.cloudRepoRequired"),
          false,
        ),
      ),
    );
    const found = repositoryFromRemote(remote);
    if (found === null)
      return yield* launchFailure(
        repo ? sourceText("error.agent.cloudRepoOriginMissing", { repo }) : sourceText("error.agent.cloudRepoRequired"),
        false,
      );
    return found;
  });

  const managedCheckout = Effect.fn("ClaudeCloudHost.managedCheckout")(function* (
    repo: string,
    env: NodeJS.ProcessEnv,
  ) {
    if (checkoutRoot === null) return yield* launchFailure(sourceText("error.agent.cloudRepoRequired"), false);
    const folder = managedCheckoutFolder(checkoutRoot, repo);
    const url = `https://github.com/${repo}.git`;
    const existing = yield* run("git", ["config", "--get", "remote.origin.url"], folder, REMOTE_TIMEOUT_MS, env).pipe(
      Effect.map((remote) => repositoryFromRemote(remote)?.toLowerCase() === repo.toLowerCase()),
      Effect.catch(() => Effect.succeed(false)),
    );
    if (existing) {
      yield* run("git", ["fetch", "--depth", "1", "origin", "HEAD"], folder, CLONE_TIMEOUT_MS, env).pipe(
        Effect.flatMap(() => run("git", ["reset", "--hard", "FETCH_HEAD"], folder, REMOTE_TIMEOUT_MS, env)),
        Effect.mapError(() => launchFailure(sourceText("error.agent.cloudRepoUnreachable", { repo }), false)),
      );
      return folder;
    }
    yield* Effect.tryPromise(() => mkdir(checkoutRoot, { recursive: true })).pipe(
      Effect.flatMap(() => Effect.tryPromise(() => rm(folder, { recursive: true, force: true }))),
      Effect.mapError(() => launchFailure(sourceText("error.agent.cloudCheckoutFailed", { repo }), false)),
    );
    yield* run(
      "git",
      ["clone", "--depth", "1", "--single-branch", url, folder],
      checkoutRoot,
      CLONE_TIMEOUT_MS,
      env,
    ).pipe(Effect.mapError(() => launchFailure(sourceText("error.agent.cloudRepoUnreachable", { repo }), false)));
    return folder;
  });

  const preflight = Effect.fn("ClaudeCloudHost.preflight")(function* ({
    folder,
    repo: requested,
  }: {
    folder: string | null;
    repo: string | null;
  }): Effect.fn.Return<CloudPreflightReady, CloudLaunchFailed> {
    const { cli, env } = yield* cloudCli();
    yield* checkAccount(cli, env);
    const gitEnv: NodeJS.ProcessEnv = {
      ...env,
      ...gitEnvironment(),
      GIT_TERMINAL_PROMPT: "0",
      GCM_INTERACTIVE: "never",
    };
    let repo = requested;
    let launchFolder: string;
    let managed = false;
    if (folder !== null) {
      const origin = yield* originRepository(folder, gitEnv, repo);
      if (repo === null) repo = origin;
      else if (origin.toLowerCase() !== repo.toLowerCase())
        return yield* launchFailure(sourceText("error.agent.cloudRepoMismatch", { repo }), false);
      yield* run("git", ["ls-remote", "--exit-code", "origin", "HEAD"], folder, REMOTE_TIMEOUT_MS, gitEnv).pipe(
        Effect.mapError(() => launchFailure(sourceText("error.agent.cloudRepoUnreachable", { repo: origin }), false)),
      );
      launchFolder = folder;
    } else {
      if (repo === null) return yield* launchFailure(sourceText("error.agent.cloudRepoRequired"), false);
      launchFolder = yield* managedCheckout(repo, gitEnv);
      managed = true;
    }
    const fingerprint = JSON.stringify([cli.executable, cli.version, repo.toLowerCase(), launchFolder]);
    return { plan: { folder: launchFolder, repo, managed, fingerprint }, cli, env };
  });

  return {
    preflight: (target) => preflight(target).pipe(Effect.map(({ plan }) => plan)),
    launch: ({ plan, goal }) =>
      Effect.gen(function* () {
        const recheck = yield* preflight({ folder: plan.managed ? null : plan.folder, repo: plan.repo });
        if (recheck.plan.fingerprint !== plan.fingerprint)
          return yield* launchFailure(sourceText("error.agent.cloudChangedAfterApproval"), false);
        const { permissionMode, model, effort } = CLAUDE_CLOUD_SETTINGS;
        const url = yield* spawnCloud(
          recheck.cli.executable,
          ["--permission-mode", permissionMode, "--model", model, "--effort", effort, "--cloud", goal],
          recheck.plan.folder,
          LAUNCH_TIMEOUT_MS,
          recheck.env,
        );
        return { url };
      }),
  };
}
