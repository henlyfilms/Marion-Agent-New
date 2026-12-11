import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import type { MarionCodeStatus } from "@marion/contracts/ipc";
import { createMarionLogger, redactSecrets, toLogValue } from "@marion/logging";
import { Effect } from "effect";

const logger = createMarionLogger("marion-code");

const READY_TIMEOUT_MS = 25_000;
const READY_POLL_INTERVAL_MS = 120;
const OUTPUT_TAIL_LIMIT = 2_000;
const STOP_TIMEOUT_MS = 8_000;

export interface MarionCodeProcessHandle {
  readonly onOutput: (listener: (chunk: string) => void) => void;
  readonly onExit: (listener: (code: number | null) => void) => void;
  readonly kill: () => void;
}

export type MarionCodeSpawner = (
  entryPath: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
) => MarionCodeProcessHandle;

export interface MarionCodeServiceOptions {
  readonly dataDir: string;
  readonly serverEntryPath: string;
  readonly spawner?: MarionCodeSpawner | undefined;
  readonly changed?: ((status: MarionCodeStatus) => void) | undefined;
  readonly readinessTimeoutMs?: number | undefined;
  readonly launchPath?: (() => Promise<string | null>) | undefined;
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

function spawnNodeMarionCodeServer(
  entryPath: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
): MarionCodeProcessHandle {
  const runtimeBinary = "bun" in process.versions ? "node" : process.execPath;
  const child: ChildProcess = spawn(runtimeBinary, [entryPath, ...args], {
    cwd,
    env,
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
      if (child.exitCode === null && !child.killed) {
        child.kill("SIGTERM");
      }
    },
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

const LEGACY_VARIABLE_PREFIXES = ["T3CODE_", "T3_CODE_", "T3_"] as const;

export function withoutLegacyMarionCodeVariables(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(environment).filter(([name]) => !LEGACY_VARIABLE_PREFIXES.some((prefix) => name.startsWith(prefix))),
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms));
}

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

async function probeServerReady(baseUrl: string): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_500);
  try {
    const response = await fetch(`${baseUrl}/`, {
      method: "GET",
      signal: controller.signal,
    });
    return response.status >= 200 && response.status < 500;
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
  #status: MarionCodeStatus = { state: "stopped", url: null, error: null };
  #process: MarionCodeProcessHandle | null = null;
  #pendingExit: Promise<void> | null = null;
  #startPromise: Promise<MarionCodeStatus> | null = null;
  #disposing = false;
  #generation = 0;

  constructor(options: MarionCodeServiceOptions) {
    this.#options = options;
    this.#spawner = options.spawner ?? spawnNodeMarionCodeServer;
    this.#readinessTimeoutMs = options.readinessTimeoutMs ?? READY_TIMEOUT_MS;
  }

  status(): Effect.Effect<MarionCodeStatus> {
    return Effect.sync(() => ({ ...this.#status }));
  }

  ensureStarted(): Effect.Effect<MarionCodeStatus> {
    return Effect.promise(() => this.#ensureStartedInternal());
  }

  restart(): Effect.Effect<MarionCodeStatus> {
    return Effect.promise(async () => {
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

  #setStatus(next: MarionCodeStatus): MarionCodeStatus {
    this.#status = next;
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

  async #waitForPreviousExit(): Promise<void> {
    const pending = this.#pendingExit;
    if (!pending) return;
    const stopped = await waitWithTimeout(pending, STOP_TIMEOUT_MS);
    if (!stopped) logger.warn("Marion Code process did not stop in time.", { timeoutMs: STOP_TIMEOUT_MS });
  }

  async #stopInternal(): Promise<void> {
    this.#generation += 1;
    this.#startPromise = null;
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

  async #ensureStartedInternal(): Promise<MarionCodeStatus> {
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

  async #startServer(): Promise<MarionCodeStatus> {
    const generation = ++this.#generation;
    const entryPath = this.#options.serverEntryPath;
    if (!existsSync(entryPath)) {
      const message = "Marion Code server bundle is not built yet. Run bun run marion-code:build.";
      logger.warn(message, { entryPath });
      return this.#setStatus({ state: "error", url: null, error: message });
    }

    this.#setStatus({ state: "starting", url: null, error: null });

    let port: number;
    try {
      port = await allocateLoopbackPort();
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not allocate a local port for Marion Code.";
      logger.warn("Failed to allocate Marion Code port.", toLogValue(error));
      return this.#setStatus({ state: "error", url: null, error: message });
    }

    if (generation !== this.#generation || this.#disposing) {
      return { ...this.#status };
    }

    const launchPath = await this.#resolveLaunchPath();
    if (generation !== this.#generation || this.#disposing) {
      return { ...this.#status };
    }

    await this.#waitForPreviousExit();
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
    const env: NodeJS.ProcessEnv = {
      ...withoutLegacyMarionCodeVariables(process.env),
      ...(launchPath ? { PATH: launchPath } : {}),
      MARION_CODE_EMBEDDED: "1",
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
    const cwd = resolve(dirname(entryPath), "..");
    let handle: MarionCodeProcessHandle;
    try {
      handle = this.#spawner(entryPath, args, env, cwd);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not launch Marion Code server.";
      logger.warn("Failed to spawn Marion Code server.", toLogValue(error));
      return this.#setStatus({ state: "error", url: null, error: message });
    }

    this.#process = handle;
    let markExited: () => void = () => undefined;
    const exited = new Promise<void>((resolveExit) => {
      markExited = resolveExit;
    });
    this.#pendingExit = exited;
    handle.onOutput((chunk) => {
      outputTail = (outputTail + redactSecrets(chunk)).slice(-OUTPUT_TAIL_LIMIT);
    });
    handle.onExit((code) => {
      exitedEarly = true;
      exitCode = code;
      markExited();
      if (this.#pendingExit === exited) {
        this.#pendingExit = null;
      }
      if (this.#process === handle) {
        this.#process = null;
      }
      if (generation !== this.#generation || this.#disposing) return;
      if (this.#status.state === "ready") {
        const message =
          code === 0
            ? "Marion Code server stopped."
            : `Marion Code server exited unexpectedly (code ${String(code ?? "unknown")}).`;
        logger.warn("Marion Code server exited.", { code });
        this.#setStatus({ state: "error", url: null, error: message });
      }
    });

    const baseUrl = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + this.#readinessTimeoutMs;
    while (Date.now() < deadline) {
      if (generation !== this.#generation || this.#disposing) {
        return { ...this.#status };
      }
      if (exitedEarly) {
        const detail = outputTail.trim().split("\n").at(-1) ?? "";
        const message = detail
          ? `Marion Code server exited before becoming ready (code ${String(exitCode ?? "unknown")}): ${detail}`
          : `Marion Code server exited before becoming ready (code ${String(exitCode ?? "unknown")}).`;
        logger.warn("Marion Code server exited during startup.", { exitCode, outputTail: outputTail.trim() });
        return this.#setStatus({ state: "error", url: null, error: message });
      }
      if (await probeServerReady(baseUrl)) {
        if (generation !== this.#generation || this.#disposing) {
          return { ...this.#status };
        }
        const embeddedUrl = `${baseUrl}/?embedded=marion-agent#token=${token}`;
        logger.info("Marion Code server is ready.", { port });
        return this.#setStatus({ state: "ready", url: embeddedUrl, error: null });
      }
      await delay(READY_POLL_INTERVAL_MS);
    }

    if (this.#process === handle) {
      handle.kill();
      this.#process = null;
    }
    const message = "Marion Code server timed out while starting.";
    logger.warn(message, { port, outputTail: outputTail.trim() });
    return this.#setStatus({ state: "error", url: null, error: message });
  }
}
