import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { Effect } from "effect";
import {
  MarionCodeService,
  type MarionCodeSpawner,
  resolveMarionCodeServerEntry,
} from "../src/main/marion-code/marion-code-service";

const ROOT = resolve(import.meta.dirname, "..");
const STAGED_FLAG = "--staged";
const RUNTIME_ROOT_PREFIX = "--runtime-root=";
const staged = process.argv.includes(STAGED_FLAG) || process.argv.some((arg) => arg.startsWith(RUNTIME_ROOT_PREFIX));
const REPORT_PATH = join(
  ROOT,
  ".marion-build",
  staged ? "marion-code-staged-e2e-report.json" : "marion-code-e2e-report.json",
);

function requestedRuntimeRoot(): string {
  const argument = process.argv.find((arg) => arg.startsWith(RUNTIME_ROOT_PREFIX));
  return argument ? resolve(argument.slice(RUNTIME_ROOT_PREFIX.length)) : join(ROOT, ".marion-build", "marion-code");
}

function electronBinary(): string {
  const path = createRequire(import.meta.url)("electron");
  if (typeof path !== "string" || !existsSync(path)) throw new Error("The Electron binary is not installed.");
  return path;
}

function copyRuntimeOutsideRepository(runtimeRoot: string, scratch: string): string {
  if (!existsSync(join(runtimeRoot, "dist", "bin.mjs"))) {
    throw new Error(`No staged Marion Code runtime at ${runtimeRoot}. Run bun run marion-code:stage.`);
  }
  const target = join(scratch, "marion-code");
  const copy = spawnSync(
    "cp",
    process.platform === "darwin" ? ["-cR", runtimeRoot, target] : ["-R", runtimeRoot, target],
  );
  if (copy.status !== 0) throw new Error(`Could not copy the staged runtime: ${copy.stderr.toString()}`);
  const outside = relative(realpathSync(ROOT), realpathSync(target));
  if (!outside.startsWith("..")) throw new Error("The staged runtime copy must be outside the repository.");
  return join(target, "dist", "bin.mjs");
}

const spawnWithElectronNode: MarionCodeSpawner = (entryPath, args, env, cwd) => {
  const child: ChildProcess = spawn(electronBinary(), [entryPath, ...args], {
    cwd,
    env: { ...env, ELECTRON_RUN_AS_NODE: "1" },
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

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}

function readAuthenticated(payload: unknown): boolean | undefined {
  if (typeof payload !== "object" || payload === null) return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(payload, "authenticated");
  return typeof descriptor?.value === "boolean" ? descriptor.value : undefined;
}

async function run(): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), "marion-code-e2e-"));
  const dataDir = join(scratch, "data");
  mkdirSync(dataDir);
  const serverEntryPath = staged
    ? copyRuntimeOutsideRepository(requestedRuntimeRoot(), scratch)
    : resolveMarionCodeServerEntry({
        isPackaged: false,
        resourcesPath: join(ROOT, ".marion-build"),
        sourceRoot: ROOT,
      });

  const observedStates: string[] = [];
  const service = new MarionCodeService({
    dataDir,
    serverEntryPath,
    ...(staged ? { spawner: spawnWithElectronNode } : {}),
    changed: (status) => {
      observedStates.push(status.state);
    },
  });

  try {
    const startBegin = performance.now();
    const initial = await Effect.runPromise(service.ensureStarted());
    const coldStartMs = Math.round(performance.now() - startBegin);
    assert(initial.state === "ready", `Expected ready state, got ${initial.state}: ${initial.error ?? ""}`);
    assert(initial.url !== null, "Expected loopback URL when ready.");

    const parsed = new URL(initial.url);
    assert(parsed.protocol === "http:" && parsed.hostname === "127.0.0.1", `Unexpected host: ${initial.url}`);
    assert(parsed.searchParams.get("embedded") === "marion-agent", "Expected embedded=marion-agent query param.");
    const token = new URLSearchParams(parsed.hash.replace(/^#/, "")).get("token");
    assert(token && token.length >= 32, "Expected non-empty auth token in hash.");

    const origin = parsed.origin;

    const indexResponse = await fetch(`${origin}/`);
    assert(indexResponse.ok, `Expected 200 for index.html, got ${indexResponse.status}`);
    const csp = indexResponse.headers.get("content-security-policy") ?? "";
    const xFrame = indexResponse.headers.get("x-frame-options");
    assert(
      csp.includes("frame-ancestors") && csp.includes("marion-app://app"),
      `Expected embedded frame-ancestors CSP, got: ${csp}`,
    );
    assert(xFrame === null, `Expected X-Frame-Options omitted in embedded mode, got: ${xFrame}`);
    const html = await indexResponse.text();
    assert(html.includes("<title>Marion Code</title>"), "Expected Marion Code document title.");
    assert(!/\bT3\b/.test(html), "Found un-rebranded T3 string in index.html.");

    const sessionBefore = await fetch(`${origin}/api/auth/session`);
    assert(sessionBefore.ok, `Expected 200 from /api/auth/session, got ${sessionBefore.status}`);
    assert(readAuthenticated(await sessionBefore.json()) === false, "Expected unauthenticated before token exchange.");

    const authResponse = await fetch(`${origin}/api/auth/browser-session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: token }),
    });
    assert(authResponse.ok, `Expected 200 from /api/auth/browser-session, got ${authResponse.status}`);
    const setCookie = authResponse.headers.get("set-cookie") ?? "";
    assert(setCookie.toLowerCase().includes("samesite=none"), `Expected SameSite=None cookie, got: ${setCookie}`);
    assert(setCookie.toLowerCase().includes("secure"), `Expected Secure cookie, got: ${setCookie}`);

    const cookieHeader = setCookie.split(";")[0] ?? "";
    const sessionAfter = await fetch(`${origin}/api/auth/session`, {
      headers: { cookie: cookieHeader },
    });
    assert(sessionAfter.ok, `Expected 200 from authenticated /api/auth/session, got ${sessionAfter.status}`);
    assert(
      readAuthenticated(await sessionAfter.json()) === true,
      "Expected authenticated=true after browser-session exchange.",
    );

    const idempotent = await Effect.runPromise(service.ensureStarted());
    assert(idempotent.url === initial.url, "ensureStarted must reuse active instance without duplicating it.");

    const restartBegin = performance.now();
    const restarted = await Effect.runPromise(service.restart());
    const restartMs = Math.round(performance.now() - restartBegin);
    assert(restarted.state === "ready" && restarted.url !== null, "Expected ready state after restart.");
    assert(restarted.url !== initial.url, "Restart must issue a fresh token and server instance.");

    await Effect.runPromise(service.dispose());

    const report = {
      ok: true,
      runtime: staged ? "staged runtime under Electron's Node, outside the repository" : "source build",
      coldStartMs,
      restartMs,
      observedStates,
      cspVerified: true,
      rebrandVerified: true,
      sameSiteNoneCookieVerified: true,
      idempotentEnsureStartedVerified: true,
      restartVerified: true,
      timestamp: new Date().toISOString(),
    };
    mkdirSync(join(ROOT, ".marion-build"), { recursive: true });
    writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await Effect.runPromise(service.dispose());
    rmSync(scratch, { recursive: true, force: true });
  }
}

run().catch((error) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
});
