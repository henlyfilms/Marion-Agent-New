import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { MarionCodeService, resolveMarionCodeServerEntry } from "../src/main/marion-code/marion-code-service";

const ROOT = resolve(import.meta.dirname, "..");
const REPORT_PATH = join(ROOT, ".marion-build", "marion-code-e2e-report.json");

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
  const dataDir = mkdtempSync(join(tmpdir(), "marion-code-e2e-"));
  const serverEntryPath = resolveMarionCodeServerEntry({
    isPackaged: false,
    resourcesPath: join(ROOT, ".marion-build"),
    sourceRoot: ROOT,
  });

  const observedStates: string[] = [];
  const service = new MarionCodeService({
    dataDir,
    serverEntryPath,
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
    assert(!html.includes("T3 Code"), "Found un-rebranded T3 Code string in index.html.");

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
    rmSync(dataDir, { recursive: true, force: true });
  }
}

run().catch((error) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
});
