import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentSummary, ConversationMessage } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { MarionDatabase } from "../src/backend/marion-database";
import { MarionCodeService, resolveMarionCodeServerEntry } from "../src/main/marion-code/marion-code-service";
import { decodeMarionCodeStatus } from "../src/preload/marion-code-decoding";

const ROOT = resolve(import.meta.dirname, "..");
const REPORT_DIR = join(ROOT, ".marion-build", "benchmarks");
const REPORT_PATH = join(REPORT_DIR, "marion-agent-bench-latest.json");

interface LatencySummary {
  readonly count: number;
  readonly minMs: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  readonly meanMs: number;
}

function roundMs(value: number): number {
  return Math.round(value * 100) / 100;
}

function summarizeLatencies(samples: readonly number[]): LatencySummary {
  const sorted = [...samples].sort((a, b) => a - b);
  const count = sorted.length;
  const pick = (fraction: number): number => {
    if (count === 0) return 0;
    const idx = Math.min(count - 1, Math.max(0, Math.floor((count - 1) * fraction)));
    return sorted[idx] ?? 0;
  };
  const sum = sorted.reduce((acc, value) => acc + value, 0);
  return {
    count,
    minMs: roundMs(pick(0)),
    p50Ms: roundMs(pick(0.5)),
    p95Ms: roundMs(pick(0.95)),
    maxMs: roundMs(pick(1)),
    meanMs: roundMs(count > 0 ? sum / count : 0),
  };
}

function makeBenchAgent(index: number): AgentSummary {
  const id = `bench-agent-${index}`;
  return {
    id,
    name: `Bot${index}`,
    title: "Code Helper",
    description: `Benchmark agent ${index}`,
    provider: "codex",
    model: "gpt-6.2-sol",
    reasoningEffort: "medium",
    threadId: `bench-thread-${index}`,
    workspacePath: `/tmp/bench-workspace-${index}`,
    avatarSeed: `bench-${index}`,
    avatarHue: null,
    avatarUrl: null,
    notifications: false,
    access: "workspace",
    preview: "",
    updatedAt: new Date(Date.now() - index * 60_000).toISOString(),
  };
}

function makeBenchMessage(agentId: string, index: number): ConversationMessage {
  const author = index % 2 === 0 ? "user" : "agent";
  return {
    id: `msg-${agentId}-${index}`,
    author,
    text:
      author === "user"
        ? `Check migration benchmark query alpha-${index} for module ${index % 17}.`
        : `Completed review for alpha-${index} across module ${index % 17} with zero regressions.`,
    status: "completed",
    createdAt: new Date(Date.now() - (500 - index) * 1_000).toISOString(),
    turnId: `turn-${agentId}-${Math.floor(index / 2)}`,
    attachments: [],
  };
}

async function runDatabaseBench(): Promise<{
  coldMigrateMs: number;
  appendMessage: LatencySummary;
  readPage: LatencySummary;
  ftsSearch: LatencySummary;
}> {
  const tempDir = mkdtempSync(join(tmpdir(), "marion-agent-bench-db-"));
  const db = new MarionDatabase(tempDir);
  try {
    const migrateStart = performance.now();
    await Effect.runPromise(db.initialize());
    const coldMigrateMs = roundMs(performance.now() - migrateStart);

    const agents = Array.from({ length: 5 }, (_, index) => makeBenchAgent(index));
    db.replaceAgents("bench:seed-agents", agents, "agents.seeded");

    const appendSamples: number[] = [];
    for (const agent of agents) {
      const threadId = agent.threadId ?? `bench-thread-${agent.id}`;
      for (let i = 0; i < 100; i += 1) {
        const message = makeBenchMessage(agent.id, i);
        const start = performance.now();
        db.appendConversationMessage({
          agentId: agent.id,
          threadId,
          activeTurnId: null,
          message,
          eventType: "conversation.message-appended",
        });
        appendSamples.push(performance.now() - start);
      }
    }

    const readSamples: number[] = [];
    for (let i = 0; i < 50; i += 1) {
      const agent = agents[i % agents.length];
      if (!agent) continue;
      const start = performance.now();
      const page = db.readConversationPage(agent.id, agent.threadId, { type: "latest" }, 50);
      readSamples.push(performance.now() - start);
      if (page.messages.length !== 50) {
        throw new Error(`Expected 50 paged messages, got ${page.messages.length}`);
      }
    }

    const searchSamples: number[] = [];
    for (let i = 0; i < 50; i += 1) {
      const term = `alpha-${(i * 7) % 100}`;
      const start = performance.now();
      const result = db.searchConversationMessages(term, undefined, undefined, 25);
      searchSamples.push(performance.now() - start);
      if (result.results.length === 0) {
        throw new Error(`Expected FTS results for ${term}`);
      }
    }

    return {
      coldMigrateMs,
      appendMessage: summarizeLatencies(appendSamples),
      readPage: summarizeLatencies(readSamples),
      ftsSearch: summarizeLatencies(searchSamples),
    };
  } finally {
    db.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function runPreloadDecoderBench(): { iterations: number; totalMs: number; opsPerSec: number } {
  const iterations = 25_000;
  const sample = {
    state: "ready",
    url: "http://127.0.0.1:41234/?embedded=marion-agent#token=0123456789abcdef0123456789abcdef",
    error: null,
  };
  const start = performance.now();
  for (let i = 0; i < iterations; i += 1) {
    const decoded = decodeMarionCodeStatus(sample);
    if (!decoded) throw new Error("Expected valid decoded Marion Code status.");
  }
  const totalMs = performance.now() - start;
  return {
    iterations,
    totalMs: roundMs(totalMs),
    opsPerSec: Math.round((iterations / totalMs) * 1_000),
  };
}

async function runMarionCodeBench(): Promise<{
  coldStartMs: number;
  restartMs: number;
  authExchangeMs: number;
  indexHtmlFetch: LatencySummary;
  sessionFetch: LatencySummary;
}> {
  const dataDir = mkdtempSync(join(tmpdir(), "marion-code-bench-"));
  const serverEntryPath = resolveMarionCodeServerEntry({
    isPackaged: false,
    resourcesPath: join(ROOT, ".marion-build"),
    sourceRoot: ROOT,
  });
  const service = new MarionCodeService({ dataDir, serverEntryPath });
  try {
    const startBegin = performance.now();
    const started = await Effect.runPromise(service.ensureStarted());
    const coldStartMs = roundMs(performance.now() - startBegin);
    if (started.state !== "ready" || !started.url) {
      throw new Error(`Marion Code failed to start: ${started.error ?? started.state}`);
    }

    const parsed = new URL(started.url);
    const origin = parsed.origin;
    const token = new URLSearchParams(parsed.hash.replace(/^#/, "")).get("token") ?? "";

    const authBegin = performance.now();
    const authRes = await fetch(`${origin}/api/auth/browser-session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: token }),
    });
    const authExchangeMs = roundMs(performance.now() - authBegin);
    if (!authRes.ok) {
      throw new Error(`Auth exchange failed with HTTP ${authRes.status}`);
    }
    const cookieHeader = (authRes.headers.get("set-cookie") ?? "").split(";")[0] ?? "";

    const indexSamples: number[] = [];
    for (let i = 0; i < 25; i += 1) {
      const t0 = performance.now();
      const res = await fetch(`${origin}/`);
      await res.text();
      indexSamples.push(performance.now() - t0);
    }

    const sessionSamples: number[] = [];
    for (let i = 0; i < 25; i += 1) {
      const t0 = performance.now();
      const res = await fetch(`${origin}/api/auth/session`, {
        headers: { cookie: cookieHeader },
      });
      await res.json();
      sessionSamples.push(performance.now() - t0);
    }

    const restartBegin = performance.now();
    const restarted = await Effect.runPromise(service.restart());
    const restartMs = roundMs(performance.now() - restartBegin);
    if (restarted.state !== "ready") {
      throw new Error(`Marion Code restart failed: ${restarted.error ?? restarted.state}`);
    }

    return {
      coldStartMs,
      restartMs,
      authExchangeMs,
      indexHtmlFetch: summarizeLatencies(indexSamples),
      sessionFetch: summarizeLatencies(sessionSamples),
    };
  } finally {
    await Effect.runPromise(service.dispose());
    rmSync(dataDir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const database = await runDatabaseBench();
  const preloadDecoder = runPreloadDecoderBench();
  const marionCode = await runMarionCodeBench();

  const report = {
    generatedAt: new Date().toISOString(),
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    database,
    preloadDecoder,
    marionCode,
  };

  mkdirSync(REPORT_DIR, { recursive: true });
  writeFileSync(REPORT_PATH, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
});
