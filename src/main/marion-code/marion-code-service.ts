import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync } from "node:fs";
import { mkdir, readlink, rm, symlink } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import type { MarionCodeStatus } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, redactSecrets, toLogValue } from "@marion/logging";
import { Effect, Schema } from "effect";
import { MARION_CODE_PROTOCOL_VERSION } from "./marion-code-wire";

const logger = createMarionLogger("marion-code");

const READY_TIMEOUT_MS = 25_000;
const READY_POLL_INTERVAL_MS = 120;
const OUTPUT_TAIL_LIMIT = 16_000;
const STOP_TIMEOUT_MS = 8_000;
const RESTART_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;
const HEALTHY_AFTER_MS = 5 * 60_000;

export interface MarionCodeProcessHandle {
  readonly onOutput: (listener: (chunk: string) => void) => void;
  readonly onExit: (listener: (code: number | null) => void) => void;
  readonly kill: () => void;
  readonly forceKill: () => void;
}

export interface MarionCodeConnection {
  readonly baseUrl: string;
  readonly token: string;
  readonly generation?: number;
}

type MarionCodeProviderRuntime = "claude" | "codex" | "antigravity" | "opencode" | "bun" | "pi" | "muse";

const MARION_CODE_DEFAULT_RUNTIME_MODE_ENV = "MARION_CODE_DEFAULT_RUNTIME_MODE";

const MARION_CODE_PROVIDER_COMMANDS_DIRECTORY_ENV = "MARION_CODE_PROVIDER_COMMANDS_DIRECTORY";

const PROVIDER_COMMANDS: Readonly<Record<string, MarionCodeProviderRuntime>> = {
  claude: "claude",
  codex: "codex",
  agy: "antigravity",
  antigravity: "antigravity",
  opencode: "opencode",
  bun: "bun",
  pi: "pi",
  muse: "muse",
};

export type MarionCodeSpawner = (
  entryPath: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
) => MarionCodeProcessHandle;

export interface MarionCodeClock {
  readonly now: () => number;
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

export class MarionCodeUnavailable extends Schema.TaggedError<MarionCodeUnavailable>()("MarionCodeUnavailable", {
  reason: Schema.String,
}) {
  override get message(): string {
    return this.reason;
  }
}

export interface MarionCodeServiceOptions {
  readonly dataDir: string;
  readonly serverEntryPath: string;
  readonly loopbackPorts?: readonly number[];
  readonly rendererOrigin?: string | null;
  readonly spawner?: MarionCodeSpawner | undefined;
  readonly changed?: ((status: MarionCodeStatus) => void) | undefined;
  readonly readinessTimeoutMs?: number | undefined;
  readonly launchPath?: (() => Promise<string | null>) | undefined;
  readonly workingDirectory?: string | undefined;
  readonly stopTimeoutMs?: number | undefined;
  readonly providerExecutable?: ((runtime: MarionCodeProviderRuntime) => string | null) | undefined;
  readonly providerCommandLinked?: ((runtime: MarionCodeProviderRuntime) => boolean) | undefined;
  readonly geminiHome?: string | undefined;
  readonly environment?: (() => Readonly<Record<string, string>>) | undefined;
  readonly defaultRuntimeMode?: (() => "full-access" | "auto") | undefined;
  readonly restartDelaysMs?: readonly number[] | undefined;
  readonly healthyAfterMs?: number | undefined;
  readonly clock?: MarionCodeClock | undefined;
}

function isExecutableFile(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function linkMarionCodeProviderCommands(
  directory: string,
  executable: (runtime: MarionCodeProviderRuntime) => string | null,
  linked: (runtime: MarionCodeProviderRuntime) => boolean,
): Promise<string | null> {
  if (process.platform === "win32") return null;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const [command, runtime] of Object.entries(PROVIDER_COMMANDS)) {
    const link = join(directory, command);
    const target = linked(runtime) ? executable(runtime) : null;
    const usable = target !== null && existsSync(target) ? target : null;
    const current = await readlink(link).catch(() => null);
    if (current === usable && usable !== null) continue;
    await rm(link, { force: true });
    if (usable !== null) await symlink(usable, link);
  }
  return directory;
}

export function resolveMarionCodeServerEntry(options: {
  readonly isPackaged: boolean;
  readonly resourcesPath: string;
  readonly sourceRoot: string;
}): string {
  const packagedEntry = join(options.resourcesPath, "marion-code", "dist", "bin.mjs");
  const sourceEntry = join(options.sourceRoot, "marion-code", "apps", "server", "dist", "bin.mjs");
  const primary = options.isPackaged ? packagedEntry : sourceEntry;
  const fallback = options.isPackaged ? sourceEntry : packagedEntry;
  if (existsSync(primary)) return primary;
  if (existsSync(fallback)) return fallback;
  return primary;
}

export function nodeMarionCodeSpawner(runtimeBinary: string, extraEnv: NodeJS.ProcessEnv = {}): MarionCodeSpawner {
  return (entryPath, args, env, cwd) => {
    const child: ChildProcess = spawn(runtimeBinary, [entryPath, ...args], {
      cwd,
      env: { ...env, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    });
    return {
      onOutput: (listener) => {
        child.stdout?.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")));
        child.stderr?.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")));
      },
      onExit: (listener) => {
        child.once("exit", (code) => listener(code));
      },
      kill: () => {
        if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
      },
      forceKill: () => {
        if (child.exitCode === null) child.kill("SIGKILL");
      },
    };
  };
}

function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not reserve a local port for Marion Code.")));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) reject(error);
        else resolvePort(port);
      });
    });
  });
}

export async function allocateMarionCodePorts(): Promise<number[]> {
  const ports = await Promise.all([allocateLoopbackPort(), allocateLoopbackPort()]);
  return [...new Set(ports)];
}

const LEGACY_VARIABLE_PREFIXES = ["T3CODE_", "T3_CODE_", "T3_"] as const;

export function withoutLegacyMarionCodeVariables(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(([name]) => !LEGACY_VARIABLE_PREFIXES.some((prefix) => name.startsWith(prefix))),
  );
}

const ERROR_TEXT = /((?:Uncaught )?(?:[A-Z][\w$]*)?Error(?: \[[A-Z_]+\])?: \S.*)$/;
const FAILURE_LEVEL = /\b(?:ERROR|FATAL)\b/;
const STACK_LINE =
  /^(?:at |- |\^|\{|\}|\[|\]|'|Require stack:|Node\.js v|code: |requireStack: |throw |node:internal\/)/;

export function describeStartupFailure(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const errorText = (line: string | undefined) => (line ? (ERROR_TEXT.exec(line)?.[1] ?? null) : null);
  const loggedFailure = errorText(lines.findLast((line) => FAILURE_LEVEL.test(line) && ERROR_TEXT.test(line)));
  if (loggedFailure) return loggedFailure;
  const anyError = errorText(lines.findLast((line) => ERROR_TEXT.test(line)));
  if (anyError) return anyError;
  return lines.findLast((line) => !STACK_LINE.test(line)) ?? "";
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

const SYSTEM_CLOCK: MarionCodeClock = {
  now: Date.now,
  sleep: (ms, signal) =>
    new Promise((resolveSleep) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        resolveSleep();
      };
      const timer = setTimeout(finish, ms);
      signal.addEventListener("abort", finish, { once: true });
      if (signal.aborted) finish();
    }),
};

async function waitWithTimeout(promise: Promise<void>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<false>((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true as const), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

const isEnvironment = Schema.is(
  Schema.Struct({
    environmentId: Schema.NonEmptyString,
    serverVersion: Schema.NonEmptyString,
    orchestrationProtocolVersion: Schema.Literal(Number(MARION_CODE_PROTOCOL_VERSION)),
  }),
);

function portInUse(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EADDRINUSE";
}

async function probeServerReady(baseUrl: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_500);
  try {
    const response = await fetch(`${baseUrl}/.well-known/t3/environment`, {
      method: "GET",
      redirect: "error",
      signal: controller.signal,
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
      await response.body?.cancel();
      return false;
    }
    return isEnvironment(await response.json());
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export class MarionCodeService {
  readonly #options: MarionCodeServiceOptions;
  readonly #spawner: MarionCodeSpawner;
  readonly #readinessTimeoutMs: number;
  readonly #stopTimeoutMs: number;
  #status: MarionCodeStatus = { state: "stopped", url: null, error: null };
  #connection: MarionCodeConnection | null = null;
  #process: MarionCodeProcessHandle | null = null;
  #exiting: { readonly handle: MarionCodeProcessHandle; readonly exited: Promise<void> } | null = null;
  #startPromise: Promise<MarionCodeStatus> | null = null;
  #disposing = false;
  #generation = 0;
  #nextPort = 0;
  #searchPath: string | null = null;
  readonly #restartDelaysMs: readonly number[];
  readonly #healthyAfterMs: number;
  readonly #clock: MarionCodeClock;
  #recovery: { readonly stop: AbortController; readonly done: Promise<MarionCodeStatus> } | null = null;
  #restarts = 0;
  #readyAt: number | null = null;

  constructor(options: MarionCodeServiceOptions) {
    this.#options = options;
    this.#spawner = options.spawner ?? nodeMarionCodeSpawner("bun" in process.versions ? "node" : process.execPath);
    this.#readinessTimeoutMs = options.readinessTimeoutMs ?? READY_TIMEOUT_MS;
    this.#stopTimeoutMs = options.stopTimeoutMs ?? STOP_TIMEOUT_MS;
    this.#restartDelaysMs = options.restartDelaysMs ?? RESTART_DELAYS_MS;
    this.#healthyAfterMs = options.healthyAfterMs ?? HEALTHY_AFTER_MS;
    this.#clock = options.clock ?? SYSTEM_CLOCK;
  }

  status(): Effect.Effect<MarionCodeStatus> {
    return Effect.sync(() => ({ ...this.#status }));
  }

  connection(): Effect.Effect<MarionCodeConnection | null> {
    return Effect.sync(() => (this.#status.state === "ready" && this.#process !== null ? this.#connection : null));
  }

  startedConnection(): Effect.Effect<MarionCodeConnection | null, MarionCodeUnavailable> {
    return Effect.suspend(() => {
      if (this.#disposing) return Effect.succeed(null);
      const settled: Effect.Effect<MarionCodeStatus> =
        this.#status.state === "error" && this.#recovery === null ? this.status() : this.ensureStarted();
      return settled.pipe(
        Effect.flatMap((status) =>
          status.state === "error"
            ? Effect.fail(
                new MarionCodeUnavailable({ reason: status.error ?? sourceText("error.app.marionCodeStopped") }),
              )
            : this.connection(),
        ),
      );
    });
  }

  ensureStarted(): Effect.Effect<MarionCodeStatus> {
    return Effect.promise(() => this.#ensureStartedInternal());
  }

  restart(): Effect.Effect<MarionCodeStatus> {
    return Effect.promise(async () => {
      this.#restarts = 0;
      await this.#stopInternal();
      return this.#ensureStartedInternal();
    });
  }

  dispose(): Effect.Effect<void> {
    return Effect.promise(async () => {
      this.#disposing = true;
      await this.#stopInternal();
    });
  }

  #setStatus(next: MarionCodeStatus, connection: MarionCodeConnection | null = null): MarionCodeStatus {
    this.#status = next;
    this.#connection = next.state === "ready" ? connection : null;
    this.#options.changed?.({ ...next });
    return { ...next };
  }

  async #resolveLaunchPath(): Promise<string | null> {
    if (!this.#options.launchPath) return null;
    try {
      return await this.#options.launchPath();
    } catch (error) {
      logger.warn("Could not read the login shell PATH for Marion Code.", toLogValue(error));
      return null;
    }
  }

  refreshProviderCommands(): Effect.Effect<void> {
    return Effect.promise(() => this.#providerCommandDirectory()).pipe(Effect.asVoid);
  }

  commandAvailable(command: string): Effect.Effect<boolean> {
    return Effect.promise(async () => {
      const managed = PROVIDER_COMMANDS[command];
      const target = managed ? (this.#options.providerExecutable?.(managed) ?? null) : null;
      if (target !== null && existsSync(target)) return true;
      const searchPath = this.#searchPath ?? (await this.#resolveLaunchPath()) ?? process.env.PATH ?? "";
      return searchPath
        .split(delimiter)
        .some((directory) => directory !== "" && isExecutableFile(join(directory, command)));
    });
  }

  async #providerCommandDirectory(): Promise<string | null> {
    const executable = this.#options.providerExecutable;
    if (!executable) return null;
    try {
      return await linkMarionCodeProviderCommands(
        join(this.#options.dataDir, "provider-bin"),
        executable,
        this.#options.providerCommandLinked ?? (() => true),
      );
    } catch (error) {
      logger.warn("Could not link the Marion Agent provider runtimes for Marion Code.", toLogValue(error));
      return null;
    }
  }

  async #waitForPreviousExit(): Promise<void> {
    const pending = this.#exiting;
    if (!pending) return;
    if (await waitWithTimeout(pending.exited, this.#stopTimeoutMs)) return;
    logger.warn("Marion Code process did not stop in time. Forcing it to stop.", { timeoutMs: this.#stopTimeoutMs });
    try {
      pending.handle.forceKill();
    } catch (error) {
      logger.warn("Could not force the Marion Code process to stop.", toLogValue(error));
    }
    if (!(await waitWithTimeout(pending.exited, this.#stopTimeoutMs))) {
      logger.warn("Marion Code process is still running after a forced stop.", { timeoutMs: this.#stopTimeoutMs });
    }
  }

  async #stopInternal(): Promise<void> {
    this.#generation += 1;
    this.#startPromise = null;
    this.#recovery?.stop.abort();
    this.#recovery = null;
    this.#readyAt = null;
    const active = this.#process;
    this.#process = null;
    if (!this.#disposing) {
      this.#setStatus({ state: "stopped", url: null, error: null });
    }
    if (active) {
      try {
        active.kill();
      } catch (error) {
        logger.warn("Could not stop Marion Code process cleanly.", toLogValue(error));
      }
    }
    await this.#waitForPreviousExit();
  }

  #recover(message: string): void {
    const readyFor = this.#readyAt === null ? 0 : this.#clock.now() - this.#readyAt;
    this.#readyAt = null;
    if (readyFor >= this.#healthyAfterMs) this.#restarts = 0;
    const stop = new AbortController();
    const recovery = { stop, done: this.#restartUntilReady(message, stop.signal) };
    this.#recovery = recovery;
    void recovery.done.finally(() => {
      if (this.#recovery === recovery) this.#recovery = null;
    });
  }

  async #restartUntilReady(firstError: string, signal: AbortSignal): Promise<MarionCodeStatus> {
    let lastError = firstError;
    while (!signal.aborted) {
      const wait = this.#restartDelaysMs[this.#restarts];
      if (wait === undefined) {
        logger.error("Marion Code stopped too many times. Marion Agent does not start it again.", {
          restarts: this.#restarts,
        });
        return this.#setStatus({
          state: "error",
          url: null,
          error: sourceText("error.app.marionCodeGaveUp", { detail: lastError }),
        });
      }
      this.#restarts += 1;
      this.#setStatus({ state: "starting", url: null, error: null });
      logger.warn("Marion Agent starts Marion Code again.", { attempt: this.#restarts, waitMs: wait });
      await this.#clock.sleep(wait, signal);
      if (signal.aborted) break;
      const status = await this.#startOnce();
      if (signal.aborted) break;
      if (status.state === "ready") return status;
      lastError = status.error ?? lastError;
    }
    return { ...this.#status };
  }

  async #ensureStartedInternal(): Promise<MarionCodeStatus> {
    if (this.#disposing) return { ...this.#status };
    while (this.#recovery) {
      const recovery = this.#recovery;
      const status = await recovery.done;
      if (!recovery.stop.signal.aborted || this.#disposing) return status;
    }
    if (this.#status.state === "error" && !this.#startPromise) this.#restarts = 0;
    return this.#startOnce();
  }

  async #startOnce(): Promise<MarionCodeStatus> {
    if (this.#status.state === "ready" && this.#process !== null && this.#status.url !== null) {
      return { ...this.#status };
    }
    if (this.#startPromise) {
      return this.#startPromise;
    }
    const launch = this.#startServer();
    this.#startPromise = launch;
    try {
      return await launch;
    } finally {
      if (this.#startPromise === launch) {
        this.#startPromise = null;
      }
    }
  }

  #startFailed(error: string): MarionCodeStatus {
    const status: MarionCodeStatus = { state: "error", url: null, error };
    return this.#recovery === null ? this.#setStatus(status) : status;
  }

  async #startServer(retryPort = true): Promise<MarionCodeStatus> {
    const generation = ++this.#generation;
    const entryPath = this.#options.serverEntryPath;
    if (!existsSync(entryPath)) {
      logger.warn("Marion Code server bundle is missing.", { entryPath });
      return this.#startFailed(sourceText("error.app.marionCodeMissing"));
    }

    this.#setStatus({ state: "starting", url: null, error: null });

    const launchPath = await this.#resolveLaunchPath();
    const providerCommands = await this.#providerCommandDirectory();
    if (generation !== this.#generation || this.#disposing) {
      return { ...this.#status };
    }

    await this.#waitForPreviousExit();
    if (generation !== this.#generation || this.#disposing) {
      return { ...this.#status };
    }

    let port: number;
    try {
      const assigned = this.#options.loopbackPorts;
      const candidate = assigned ? assigned[this.#nextPort] : await allocateLoopbackPort();
      if (candidate === undefined) return this.#startFailed(sourceText("error.app.marionCodeNoPort"));
      port = candidate;
      if (assigned) this.#nextPort = (this.#nextPort + 1) % assigned.length;
    } catch (error) {
      if (generation !== this.#generation || this.#disposing) return { ...this.#status };
      if (retryPort && portInUse(error)) return this.#startServer(false);
      logger.warn("Failed to allocate Marion Code port.", toLogValue(error));
      return this.#startFailed(sourceText("error.app.marionCodeNoPort"));
    }
    if (generation !== this.#generation || this.#disposing) {
      return { ...this.#status };
    }

    const token = randomBytes(32).toString("hex");
    const args = [
      "--mode",
      "web",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--base-dir",
      this.#options.dataDir,
      "--no-browser",
    ];
    const basePath = launchPath ?? process.env.PATH;
    const path = [providerCommands, basePath].filter((entry) => entry).join(delimiter);
    this.#searchPath = path || null;
    const env: NodeJS.ProcessEnv = {
      ...withoutLegacyMarionCodeVariables(process.env),
      ...this.#options.environment?.(),
      ...(path ? { PATH: path } : {}),
      ...(providerCommands ? { [MARION_CODE_PROVIDER_COMMANDS_DIRECTORY_ENV]: providerCommands } : {}),
      ...(this.#options.defaultRuntimeMode
        ? { [MARION_CODE_DEFAULT_RUNTIME_MODE_ENV]: this.#options.defaultRuntimeMode() }
        : {}),
      ...(this.#options.geminiHome ? { MARION_CODE_ANTIGRAVITY_SIGN_IN_HOME: this.#options.geminiHome } : {}),
      MARION_CODE_EMBEDDED: "1",
      MARION_CODE_FRAME_PARENT_ORIGIN: this.#options.rendererOrigin ?? "marion-app://app",
      MARION_CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
      MARION_CODE_DEV_AUTH_TOKEN: token,
      MARION_CODE_NO_BROWSER: "true",
      MARION_CODE_OTLP_TRACES_URL: "",
      MARION_CODE_OTLP_METRICS_URL: "",
      MARION_CODE_OTLP_LOGS_URL: "",
      MARION_CODE_TELEMETRY_ENABLED: "false",
    };

    let outputTail = "";
    let exitedEarly = false;
    let exitCode: number | null = null;
    const cwd = this.#options.workingDirectory ?? homedir();
    let handle: MarionCodeProcessHandle;
    try {
      handle = this.#spawner(entryPath, args, env, cwd);
    } catch (error) {
      if (retryPort && portInUse(error)) return this.#startServer(false);
      logger.warn("Failed to spawn Marion Code server.", toLogValue(error));
      return this.#startFailed(sourceText("error.app.marionCodeLaunchFailed"));
    }

    this.#process = handle;
    let markExited: () => void = () => undefined;
    const exiting = {
      handle,
      exited: new Promise<void>((resolveExit) => {
        markExited = resolveExit;
      }),
    };
    this.#exiting = exiting;
    handle.onOutput((chunk) => {
      outputTail = (outputTail + redactSecrets(chunk)).slice(-OUTPUT_TAIL_LIMIT);
    });
    handle.onExit((code) => {
      exitedEarly = true;
      exitCode = code;
      markExited();
      if (this.#exiting === exiting) this.#exiting = null;
      if (this.#process === handle) {
        this.#process = null;
      }
      if (generation !== this.#generation || this.#disposing) return;
      if (this.#status.state === "ready") {
        const message =
          code === 0
            ? sourceText("error.app.marionCodeStopped")
            : sourceText("error.app.marionCodeCrashed", { code: String(code ?? "?") });
        logger.warn("Marion Code server exited.", { code });
        this.#recover(message);
      }
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + this.#readinessTimeoutMs;
    while (Date.now() < deadline) {
      if (generation !== this.#generation || this.#disposing) {
        return { ...this.#status };
      }
      if (exitedEarly) {
        if (retryPort && /\bEADDRINUSE\b|address already in use/iu.test(outputTail)) return this.#startServer(false);
        const detail = describeStartupFailure(outputTail);
        const code = String(exitCode ?? "?");
        const message = detail
          ? sourceText("error.app.marionCodeExitedDuringStart", { code, detail })
          : sourceText("error.app.marionCodeExitedDuringStartNoDetail", { code });
        logger.warn("Marion Code server exited during startup.", { exitCode, outputTail: outputTail.trim() });
        return this.#startFailed(message);
      }
      if (await probeServerReady(baseUrl)) {
        if (generation !== this.#generation || this.#disposing) {
          return { ...this.#status };
        }
        if (exitedEarly) continue;
        const embeddedUrl = `${baseUrl}/?embedded=marion-agent#token=${token}`;
        logger.info("Marion Code server is ready.", { port });
        this.#readyAt = this.#clock.now();
        return this.#setStatus({ state: "ready", url: embeddedUrl, error: null }, { baseUrl, token, generation });
      }
      await delay(READY_POLL_INTERVAL_MS);
    }

    if (generation !== this.#generation || this.#disposing) return { ...this.#status };
    if (this.#process === handle) {
      handle.kill();
      this.#process = null;
    }
    if (retryPort && /\bEADDRINUSE\b|address already in use/iu.test(outputTail)) return this.#startServer(false);
    logger.warn("Marion Code server timed out while starting.", { port, outputTail: outputTail.trim() });
    return this.#startFailed(sourceText("error.app.marionCodeTimedOut"));
  }
}
