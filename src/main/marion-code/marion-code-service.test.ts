import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allocateMarionCodePorts } from "./marion-code-ports";
import { marionCodeProviderSwitchEnvironment } from "./marion-code-provider-switches";
import {
  describeStartupFailure,
  type MarionCodeClock,
  type MarionCodeProcessHandle,
  MarionCodeService,
  type MarionCodeSpawner,
  withoutLegacyMarionCodeVariables,
} from "./marion-code-service";

interface FakeServer {
  readonly id: number;
  alive: boolean;
  spawnedWhileOtherAlive: boolean;
  forceKilled?: boolean;
  crash: (code: number | null) => void;
}

function crashingSpawner(output: string, code: number): MarionCodeSpawner {
  return () => {
    let outputListener: (chunk: string) => void = () => undefined;
    let exitListener: (code: number | null) => void = () => undefined;
    setTimeout(() => {
      outputListener(output);
      exitListener(code);
    }, 20);
    return {
      onOutput: (listener) => {
        outputListener = listener;
      },
      onExit: (listener) => {
        exitListener = listener;
      },
      kill: () => undefined,
      forceKill: () => undefined,
    };
  };
}

const MISSING_PACKAGE_CRASH = [
  "[23:21:30.664] INFO (#184):",
  "  InterruptError: All fibers interrupted without error",
  "      at CodexDriver.create (file:///app/dist/runtimeLayer.mjs:19:9642)",
  "[23:21:30.692] ERROR (#2): Error: Cannot find module 'undici'",
  "Require stack:",
  "- /app/dist/outboundHttp-CBZg_zqp.mjs",
  "    at Module._resolveFilename (node:internal/modules/cjs/loader:1571:15)",
  "    at loadUndici (file:///app/dist/outboundHttp-CBZg_zqp.mjs:3:154)",
  "",
].join("\n");

function fakeSpawner(options: {
  readonly ready: boolean;
  readonly exitDelayMs: number;
  readonly ignoresTerminate?: boolean;
  readonly readyStarts?: number;
  readonly unrelated?: boolean;
}) {
  const servers: FakeServer[] = [];
  const ready = () => options.ready && servers.length <= (options.readyStarts ?? Number.POSITIVE_INFINITY);
  const environments: NodeJS.ProcessEnv[] = [];
  const spawner: MarionCodeSpawner = (_entry, args, env): MarionCodeProcessHandle => {
    environments.push(env);
    const server: FakeServer = {
      id: servers.length + 1,
      alive: true,
      spawnedWhileOtherAlive: servers.some((other) => other.alive),
      crash: (code) => stop(code),
    };
    servers.push(server);
    const port = Number(args[args.indexOf("--port") + 1]);
    let http: Server | null = null;
    if (ready()) {
      http = createServer((request, response) => {
        if (options.unrelated || request.url !== "/.well-known/t3/environment") return response.end("ok");
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ environmentId: "test", serverVersion: "1.0", orchestrationProtocolVersion: 2 }));
      });
      http.listen(port, "127.0.0.1");
    }
    const exitListeners: Array<(code: number | null) => void> = [];
    let killed = false;
    if (!ready() && options.readyStarts !== undefined) setTimeout(() => stop(1), 5);
    const stop = (code: number | null) => {
      if (killed) return;
      killed = true;
      setTimeout(() => {
        http?.close();
        server.alive = false;
        for (const listener of exitListeners) listener(code);
      }, options.exitDelayMs);
    };
    return {
      onOutput: () => undefined,
      onExit: (listener) => {
        exitListeners.push(listener);
      },
      kill: () => {
        if (!options.ignoresTerminate) stop(0);
      },
      forceKill: () => {
        server.forceKilled = true;
        stop(null);
      },
    };
  };
  return { spawner, servers, environments };
}

function testClock(startAt = 1_000_000) {
  let now = startAt;
  const waits: number[] = [];
  const held: Array<() => void> = [];
  let hold = false;
  const clock: MarionCodeClock = {
    now: () => now,
    sleep: (ms, signal) => {
      waits.push(ms);
      now += ms;
      if (!hold) return Promise.resolve();
      return new Promise((resolve) => {
        held.push(resolve);
        signal.addEventListener("abort", () => resolve(), { once: true });
      });
    },
  };
  return {
    clock,
    waits,
    advance: (ms: number) => {
      now += ms;
    },
    holdSleeps: () => {
      hold = true;
    },
    releaseSleeps: () => {
      hold = false;
      for (const release of held.splice(0)) release();
    },
  };
}

describe("MarionCodeService", () => {
  let dir: string;
  let entry: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "marion-code-service-"));
    entry = join(dir, "bin.mjs");
    writeFileSync(entry, "");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("does not trust an unrelated HTTP server that answers every route", async () => {
    const fake = fakeSpawner({ ready: true, exitDelayMs: 5, unrelated: true });
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner: fake.spawner,
      readinessTimeoutMs: 300,
    });
    expect((await Effect.runPromise(service.ensureStarted())).state).toBe("error");
    expect(await Effect.runPromise(service.connection())).toBeNull();
    await Effect.runPromise(service.dispose());
  });

  it.each([1, 2])("reallocates the port once after %s address conflicts", async (conflicts) => {
    const fake = fakeSpawner({ ready: true, exitDelayMs: 5 });
    const occupied = crashingSpawner("Error: listen EADDRINUSE: address already in use", 1);
    const ports: string[] = [];
    const spawner: MarionCodeSpawner = (path, args, env, cwd) => {
      ports.push(args[args.indexOf("--port") + 1] ?? "");
      return (ports.length <= conflicts ? occupied : fake.spawner)(path, args, env, cwd);
    };
    const loopbackPorts = await allocateMarionCodePorts(join(dir, "ports.json"));
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner,
      loopbackPorts,
      rendererOrigin: "http://localhost:5173",
    });
    expect((await Effect.runPromise(service.ensureStarted())).state).toBe(conflicts === 1 ? "ready" : "error");
    expect(ports).toEqual(loopbackPorts.map(String));
    if (conflicts === 1) expect(fake.environments[0]?.MARION_CODE_FRAME_PARENT_ORIGIN).toBe("http://localhost:5173");
    await Effect.runPromise(service.dispose());
  });

  it("rotates the allowed ports so connected phones see a new origin on restart", async () => {
    const fake = fakeSpawner({ ready: true, exitDelayMs: 5 });
    const ports = await allocateMarionCodePorts(join(dir, "ports.json"));
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner: fake.spawner,
      loopbackPorts: ports,
    });
    try {
      expect(ports).toHaveLength(2);
      for (const [index, port] of [ports[0], ports[1], ports[0]].entries()) {
        const status = await Effect.runPromise(index === 0 ? service.ensureStarted() : service.restart());
        expect(status.state).toBe("ready");
        expect((await Effect.runPromise(service.connection()))?.baseUrl).toBe(`http://127.0.0.1:${port}`);
      }
    } finally {
      await Effect.runPromise(service.dispose());
    }
  });

  it("waits for the old server to exit before a restart starts a new one", async () => {
    const fake = fakeSpawner({ ready: true, exitDelayMs: 150 });
    const service = new MarionCodeService({ dataDir: dir, serverEntryPath: entry, spawner: fake.spawner });
    expect((await Effect.runPromise(service.ensureStarted())).state).toBe("ready");
    expect((await Effect.runPromise(service.restart())).state).toBe("ready");
    expect(fake.servers).toHaveLength(2);
    expect(fake.servers[1]?.spawnedWhileOtherAlive).toBe(false);
    await Effect.runPromise(service.dispose());
    expect(fake.servers.every((server) => !server.alive)).toBe(true);
  });

  it("waits for a timed-out server to exit before the next start", async () => {
    const fake = fakeSpawner({ ready: false, exitDelayMs: 150 });
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner: fake.spawner,
      readinessTimeoutMs: 200,
    });
    expect((await Effect.runPromise(service.ensureStarted())).state).toBe("error");
    expect(fake.servers[0]?.alive).toBe(true);
    expect((await Effect.runPromise(service.ensureStarted())).state).toBe("error");
    expect(fake.servers[1]?.spawnedWhileOtherAlive).toBe(false);
    await Effect.runPromise(service.dispose());
  });

  it("leaves one live server when a restart and an open overlap", async () => {
    const fake = fakeSpawner({ ready: true, exitDelayMs: 150 });
    const service = new MarionCodeService({ dataDir: dir, serverEntryPath: entry, spawner: fake.spawner });
    await Effect.runPromise(service.ensureStarted());
    const results = await Promise.all([
      Effect.runPromise(service.restart()),
      Effect.runPromise(service.ensureStarted()),
      Effect.runPromise(service.restart()),
    ]);
    const status = await Effect.runPromise(service.status());
    expect(status.state).toBe("ready");
    expect(results.at(-1)?.state).toBe("ready");
    expect(fake.servers.filter((server) => server.alive)).toHaveLength(1);
    expect(fake.servers.every((server) => !server.spawnedWhileOtherAlive)).toBe(true);
    await Effect.runPromise(service.dispose());
    expect(fake.servers.every((server) => !server.alive)).toBe(true);
  });

  it("starts a crashed server again after a short wait and gives waiting callers the new server", async () => {
    const fake = fakeSpawner({ ready: true, exitDelayMs: 5 });
    const time = testClock();
    const states: string[] = [];
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner: fake.spawner,
      clock: time.clock,
      changed: (status) => states.push(status.state),
    });
    await Effect.runPromise(service.ensureStarted());
    const first = await Effect.runPromise(service.connection());
    fake.servers[0]?.crash(null);
    await vi.waitFor(() => expect(time.waits).toHaveLength(1));
    const next = await Effect.runPromise(service.startedConnection());
    expect(next?.token).not.toBe(first?.token);
    expect(next).not.toBeNull();
    expect(fake.servers).toHaveLength(2);
    expect(time.waits).toEqual([1_000]);
    expect(states).not.toContain("error");
    await Effect.runPromise(service.dispose());
  });

  it("stops after the last wait, shows one clear error and fails waiting callers at once", async () => {
    const fake = fakeSpawner({ ready: true, exitDelayMs: 5, readyStarts: 1 });
    const time = testClock();
    const states: string[] = [];
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner: fake.spawner,
      clock: time.clock,
      restartDelaysMs: [100, 200, 400],
      changed: (status) => states.push(status.state),
    });
    await Effect.runPromise(service.ensureStarted());
    fake.servers[0]?.crash(9);
    await vi.waitFor(() => expect(states.at(-1)).toBe("error"), 5_000);
    expect(time.waits).toEqual([100, 200, 400]);
    expect(fake.servers).toHaveLength(4);
    expect(states.filter((state) => state === "error")).toHaveLength(1);
    const status = await Effect.runPromise(service.status());
    expect(status.error).toMatch(/stopped too many times.*code 1/u);
    const refused = await Effect.runPromise(Effect.flip(service.startedConnection()));
    expect(refused.reason).toBe(status.error);
    expect(fake.servers).toHaveLength(4);
    await Effect.runPromise(service.dispose());
  });

  it("counts crashes again from zero only after the server was healthy for long enough", async () => {
    const fake = fakeSpawner({ ready: true, exitDelayMs: 5 });
    const time = testClock();
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner: fake.spawner,
      clock: time.clock,
      restartDelaysMs: [100, 200],
      healthyAfterMs: 60_000,
    });
    const crashLast = async () => {
      const waits = time.waits.length;
      fake.servers.at(-1)?.crash(1);
      await vi.waitFor(() => expect(time.waits).toHaveLength(waits + 1));
      return Effect.runPromise(service.ensureStarted());
    };
    await Effect.runPromise(service.ensureStarted());
    expect((await crashLast()).state).toBe("ready");
    time.advance(60_000);
    expect((await crashLast()).state).toBe("ready");
    expect((await crashLast()).state).toBe("ready");
    expect(time.waits).toEqual([100, 100, 200]);
    fake.servers.at(-1)?.crash(1);
    await vi.waitFor(async () => expect((await Effect.runPromise(service.status())).state).toBe("error"));
    expect(time.waits).toEqual([100, 100, 200]);
    expect((await Effect.runPromise(service.ensureStarted())).state).toBe("ready");
    expect((await crashLast()).state).toBe("ready");
    expect(time.waits).toEqual([100, 100, 200, 100]);
    await Effect.runPromise(service.dispose());
  });

  it("never starts the server again after a quit, and an owner restart replaces a waiting one", async () => {
    const fake = fakeSpawner({ ready: true, exitDelayMs: 5 });
    const time = testClock();
    time.holdSleeps();
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner: fake.spawner,
      clock: time.clock,
    });
    await Effect.runPromise(service.ensureStarted());
    fake.servers[0]?.crash(1);
    await vi.waitFor(() => expect(time.waits).toHaveLength(1));
    const waiting = Effect.runPromise(service.startedConnection());
    expect((await Effect.runPromise(service.restart())).state).toBe("ready");
    expect(await waiting).not.toBeNull();
    expect(fake.servers).toHaveLength(2);
    fake.servers[1]?.crash(1);
    await vi.waitFor(() => expect(time.waits).toHaveLength(2));
    await Effect.runPromise(service.dispose());
    time.releaseSleeps();
    expect(await Effect.runPromise(service.startedConnection())).toBeNull();
    await Effect.runPromise(service.ensureStarted());
    expect(fake.servers).toHaveLength(2);
    expect(fake.servers.every((server) => !server.alive)).toBe(true);
  });

  it("starts the server with Marion Code variables, no legacy variables and no telemetry", async () => {
    const fake = fakeSpawner({ ready: true, exitDelayMs: 0 });
    const service = new MarionCodeService({ dataDir: dir, serverEntryPath: entry, spawner: fake.spawner });
    await Effect.runPromise(service.ensureStarted());
    const env = fake.environments[0] ?? {};
    expect(env.MARION_CODE_TELEMETRY_ENABLED).toBe("false");
    expect(env.MARION_CODE_NO_BROWSER).toBe("true");
    expect(env.MARION_CODE_FRAME_PARENT_ORIGIN).toBe("marion-app://app");
    expect(env.MARION_CODE_DEV_AUTH_TOKEN).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(env).filter((name) => /^T3(?:CODE)?_/.test(name))).toEqual([]);
    expect(env.MARION_CODE_ANTIGRAVITY_SIGN_IN_HOME).toBeUndefined();
    await Effect.runPromise(service.dispose());
  });

  it("names the switched off providers at each start of the server", async () => {
    const fake = fakeSpawner({ ready: true, exitDelayMs: 0 });
    let switchedOff: readonly ("claude" | "codex" | "ollama")[] = ["claude", "ollama"];
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner: fake.spawner,
      environment: () => marionCodeProviderSwitchEnvironment(switchedOff),
    });
    await Effect.runPromise(service.ensureStarted());
    switchedOff = [];
    await Effect.runPromise(service.restart());
    expect(fake.environments.map((env) => env.MARION_CODE_SWITCHED_OFF_PROVIDERS)).toEqual(["claudeAgent,ollama", ""]);
    await Effect.runPromise(service.dispose());
  });

  it("gives the server the Marion Agent provider runtimes and the Gemini folder", async () => {
    const runtimes = join(dir, "runtimes");
    mkdirSync(runtimes);
    const antigravity = join(runtimes, "antigravity");
    writeFileSync(antigravity, "");
    const fake = fakeSpawner({ ready: true, exitDelayMs: 0 });
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner: fake.spawner,
      launchPath: async () => "/usr/bin:/bin",
      providerExecutable: (runtime) => (runtime === "antigravity" ? antigravity : join(runtimes, "opencode")),
      geminiHome: "/home/owner/.gemini",
    });
    await Effect.runPromise(service.ensureStarted());
    const env = fake.environments[0] ?? {};
    const commands = join(dir, "provider-bin");
    expect(env.PATH).toBe(`${commands}:/usr/bin:/bin`);
    expect(env.MARION_CODE_PROVIDER_COMMANDS_DIRECTORY).toBe(commands);
    expect(readlinkSync(join(commands, "agy"))).toBe(antigravity);
    expect(readlinkSync(join(commands, "antigravity"))).toBe(antigravity);
    expect(existsSync(join(commands, "opencode"))).toBe(false);
    expect(env.MARION_CODE_ANTIGRAVITY_SIGN_IN_HOME).toBe("/home/owner/.gemini");
    await Effect.runPromise(service.dispose());
  });

  it("removes an old runtime link and keeps the managed folder first on PATH for later runtimes", async () => {
    const commands = join(dir, "provider-bin");
    mkdirSync(commands);
    symlinkSync(join(dir, "gone"), join(commands, "opencode"));
    const fake = fakeSpawner({ ready: true, exitDelayMs: 0 });
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner: fake.spawner,
      launchPath: async () => "/usr/bin:/bin",
      providerExecutable: () => null,
    });
    await Effect.runPromise(service.ensureStarted());
    expect(fake.environments[0]?.PATH).toBe(`${commands}:/usr/bin:/bin`);
    expect(readdirSync(commands)).toEqual([]);
    await Effect.runPromise(service.dispose());
  });

  it("reports the error line, not the last stack frame, when the server exits during startup", async () => {
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner: crashingSpawner(MISSING_PACKAGE_CRASH, 1),
    });
    const status = await Effect.runPromise(service.ensureStarted());
    expect(status.state).toBe("error");
    expect(status.error).toBe("Marion Code stopped while it started (code 1): Error: Cannot find module 'undici'");
  });

  it("finds the error in uncaught Node output and falls back to the last plain line", () => {
    expect(
      describeStartupFailure(
        [
          "node:internal/modules/esm/resolve:1",
          "  throw err;",
          "  ^",
          "",
          "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'zod' imported from /app/dist/bin.mjs",
          "    at packageResolve (node:internal/modules/esm/resolve:1:1)",
          "{",
          "  code: 'ERR_MODULE_NOT_FOUND'",
          "}",
          "",
          "Node.js v24.22.3",
        ].join("\n"),
      ),
    ).toBe("Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'zod' imported from /app/dist/bin.mjs");
    expect(describeStartupFailure("Listening failed: port in use\n")).toBe("Listening failed: port in use");
    expect(describeStartupFailure("")).toBe("");
  });

  it("forces a server that ignores the stop request to exit before a restart", async () => {
    const fake = fakeSpawner({ ready: true, exitDelayMs: 10, ignoresTerminate: true });
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      spawner: fake.spawner,
      stopTimeoutMs: 100,
    });
    expect((await Effect.runPromise(service.ensureStarted())).state).toBe("ready");
    expect((await Effect.runPromise(service.restart())).state).toBe("ready");
    expect(fake.servers[0]?.forceKilled).toBe(true);
    expect(fake.servers[1]?.spawnedWhileOtherAlive).toBe(false);
    await Effect.runPromise(service.dispose());
  });

  it("starts the server in the given working folder, not in the app bundle", async () => {
    const folders: string[] = [];
    const fake = fakeSpawner({ ready: true, exitDelayMs: 0 });
    const service = new MarionCodeService({
      dataDir: dir,
      serverEntryPath: entry,
      workingDirectory: dir,
      spawner: (entryPath, args, env, cwd) => {
        folders.push(cwd);
        return fake.spawner(entryPath, args, env, cwd);
      },
    });
    await Effect.runPromise(service.ensureStarted());
    expect(folders).toEqual([dir]);
    await Effect.runPromise(service.dispose());
  });

  it("removes inherited legacy variables", () => {
    expect(
      withoutLegacyMarionCodeVariables({
        T3CODE_HOME: "/legacy",
        T3_CODE_PORT: "1",
        T3_MCP_URL: "http://legacy",
        MARION_CODE_HOME: "/current",
        PATH: "/bin",
      }),
    ).toEqual({ MARION_CODE_HOME: "/current", PATH: "/bin" });
  });
});
