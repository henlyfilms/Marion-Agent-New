import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_WORKLOAD_SETTINGS, type MemoryPressureLevel } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { Effect } from "effect";
import type { CoderRunReport, CoderRunStart } from "../src/backend/agent/personal-tools";
import { startWorkRun } from "../src/backend/agent/work-run-cards";
import { getString } from "../src/backend/protocol";
import { CoderRelay } from "../src/main/coder-relay";
import { LocalRamGuard } from "../src/main/local-memory/local-ram-guard";
import { ollamaModelsReader } from "../src/main/local-memory/ollama-models";
import { ollamaModelUnloader } from "../src/main/local-memory/ollama-unload";
import type {
  BuilderThreadFollow,
  BuilderThreadOutcome,
  BuilderThreadRunner,
  BuilderThreadStart,
} from "../src/main/marion-code/builder-thread-runs";

const OUT = resolve(import.meta.dirname, "../.marion-build/builder-ollama-memory-e2e");
const CHAT_MODEL = "qwen3:8b";
const IDLE_MODEL = "idle-giant:27b";
const HOUR = 60 * 60_000;

const checks: { name: string; passed: boolean; detail?: unknown }[] = [];
function check(name: string, passed: boolean, detail?: unknown): void {
  checks.push({ name, passed, ...(detail === undefined ? {} : { detail }) });
  if (!passed) process.exitCode = 1;
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await new Promise((done) => setImmediate(done));
}

async function waitFor(label: string, read: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  while (!read()) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
    await new Promise((done) => setTimeout(done, 10));
  }
}

const unloads: string[] = [];
const fake = { loaded: new Map<string, string>(), unloads };

async function bodyOf(request: IncomingMessage): Promise<DynamicRecord> {
  const chunks: Buffer[] = [];
  for await (const part of request) chunks.push(Buffer.from(part));
  const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  return isDynamicRecord(body) ? body : {};
}

const server = createServer((request, response) => {
  const json = (value: unknown) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(value));
  };
  if (request.url === "/api/ps")
    return json({
      models: [...fake.loaded].map(([name, expires]) => ({
        name,
        model: name,
        size: 8_000_000_000,
        size_vram: 8_000_000_000,
        expires_at: expires,
        context_length: 8_192,
      })),
    });
  if (request.url === "/api/generate") {
    void bodyOf(request).then((body) => {
      const model = getString(body, "model") ?? "";
      if (body.keep_alive === 0) {
        fake.unloads.push(model);
        fake.loaded.delete(model);
      }
      json({ model, done: true, done_reason: "unload" });
    });
    return;
  }
  response.writeHead(404).end();
});

class FakeThreads implements BuilderThreadRunner {
  readonly started: string[] = [];
  readonly #finish = new Map<string, () => void>();

  run(start: BuilderThreadStart): Effect.Effect<BuilderThreadOutcome> {
    return Effect.callback<BuilderThreadOutcome>((resume) => {
      const threadId = `thread:${start.runId}`;
      this.started.push(start.runId);
      start.threadReady({ threadId, resumed: false });
      const end = (status: BuilderThreadOutcome["status"]) => {
        this.#finish.delete(start.runId);
        start.signal.removeEventListener("abort", stop);
        resume(Effect.succeed({ threadId, resumed: false, status, text: "Done.", error: null, usage: null }));
      };
      const stop = () => end("stopped");
      this.#finish.set(start.runId, () => end("completed"));
      start.signal.addEventListener("abort", stop);
    });
  }

  finish(runId: string): void {
    this.#finish.get(runId)?.();
  }

  follow(_start: BuilderThreadFollow): Effect.Effect<BuilderThreadOutcome | null> {
    return Effect.succeed(null);
  }

  watch(): { close(): void } {
    return { close: () => {} };
  }

  idle(): Effect.Effect<boolean> {
    return Effect.succeed(true);
  }
}

let failure: string | null = null;
const root = await mkdtemp(join(tmpdir(), "marion-builder-ollama-memory-"));
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const bound = server.address();
const address = `http://127.0.0.1:${typeof bound === "object" && bound ? bound.port : 0}`;
const clock = { moved: 0 };
let pressure: MemoryPressureLevel = "normal";
let relay: CoderRelay | null = null;
const guard = new LocalRamGuard({
  readings: {
    memory: () =>
      Effect.sync(() => {
        const used = fake.loaded.size > 0 ? 0.9 : 0.5;
        return { totalBytes: 16 * 1024 ** 3, availableBytes: Math.round(16 * 1024 ** 3 * (1 - used)) };
      }),
    pressure: () => Effect.sync(() => pressure),
    models: ollamaModelsReader(address),
  },
  settings: () => DEFAULT_WORKLOAD_SETTINGS,
  unloading: {
    inUse: () => Effect.sync(() => relay?.usesLocalModel() ?? false),
    unload: ollamaModelUnloader(address),
  },
  onError: () => {},
  now: () => Date.now() + clock.moved,
});
const tick = () => Effect.runPromise(guard.tick());
const threads = new FakeThreads();
const reports = new Map<string, CoderRunReport>();
let runs = 0;

function runIn(folder: string, overrides: Partial<CoderRunStart> = {}): CoderRunStart {
  runs += 1;
  const runId = `run${runs}`.padEnd(16, "0");
  const provider = overrides.provider ?? "ollama";
  const model = overrides.model ?? CHAT_MODEL;
  const card = startWorkRun({
    id: runId,
    kind: "coder",
    provider,
    model,
    effort: "medium",
    title: "Builder memory run",
    folder,
    step: { kind: "start", detail: "Test" },
  });
  return {
    runId,
    agentId: "agent-1",
    provider,
    model,
    effort: "medium",
    folder,
    prompt: "Reply with OK",
    newSession: false,
    label: "Builder memory run",
    mcpServers: {},
    addDirs: [],
    recovery: { threadId: "conversation-1", turnId: "turn-1", card, handoff: "Test task" },
    ...overrides,
  };
}

async function start(run: CoderRunStart): Promise<string> {
  if (!relay) throw new Error("No relay.");
  await Effect.runPromise(relay.start(run, (report) => void reports.set(run.runId, report)));
  await settle();
  return run.runId;
}

const started = (runId: string) => threads.started.includes(runId);

async function finish(runId: string): Promise<CoderRunReport | undefined> {
  threads.finish(runId);
  await waitFor(`the report of ${runId}`, () => reports.has(runId));
  return reports.get(runId);
}

async function freeMemory(): Promise<void> {
  pressure = "normal";
  fake.loaded.clear();
  clock.moved += 2 * 60_000;
  await tick();
}

try {
  const folder = join(root, "project");
  const other = join(root, "other");
  mkdirSync(folder, { recursive: true });
  mkdirSync(other, { recursive: true });
  relay = new CoderRelay({
    path: join(root, "state", "marion-coder-folders-v1.json"),
    threads,
    ollamaServer: () => Effect.succeed({ address, reachable: true }),
    localMemory: () => guard,
  });
  mkdirSync(join(root, "state"), { recursive: true });
  await Effect.runPromise(relay.load());

  fake.loaded.set(IDLE_MODEL, new Date(Date.now() + HOUR).toISOString());
  const above = await tick();
  check("a loaded idle model above the ceiling holds local work", above.pausedWork === "local", above);
  const waiting = await start(runIn(folder));
  const named = await start(runIn(other, { model: "default" }));
  check("(a) an Ollama Builder waits above the ceiling", !started(waiting) && !started(named), threads.started);
  check("(a) the owner's notice shows that work waits", guard.snapshot().workWaiting);
  check("(a) a waiting run does not keep the idle model loaded", !relay.usesLocalModel());
  check("(a) a waiting run does not hold its folder", !relay.folderBusy(folder));
  await tick();
  check("(a) the idle model is unloaded", fake.unloads.join() === IDLE_MODEL, fake.unloads);
  await settle();
  check("(a) the run starts by itself after the unload", started(waiting), threads.started);
  check("(a) a Builder with the default model starts too", started(named), threads.started);
  check("(a) the run completes", (await finish(waiting))?.status === "completed");
  check("(a) the default model run completes", (await finish(named))?.status === "completed");

  await freeMemory();
  fake.unloads.length = 0;
  const busy = await start(runIn(folder));
  check("(b) an Ollama Builder starts while memory is free", started(busy));
  fake.loaded.set(IDLE_MODEL, new Date(Date.now() + 24 * HOUR).toISOString());
  for (let sample = 0; sample < 3; sample += 1) {
    clock.moved += 2 * 60_000;
    await tick();
  }
  check("(b) a started Ollama Builder prevents the unload", fake.unloads.length === 0, fake.unloads);
  check("(b) the started run completes", (await finish(busy))?.status === "completed");

  await freeMemory();
  fake.unloads.length = 0;
  fake.loaded.set(CHAT_MODEL, new Date(Date.now() + 24 * HOUR).toISOString());
  const own = await tick();
  const loaded = await start(runIn(folder));
  check("(c) a run whose model is loaded starts above the ceiling", own.pausedWork === "local" && started(loaded), own);
  check("(c) its model is not unloaded", fake.unloads.length === 0, fake.unloads);

  pressure = "critical";
  const critical = await tick();
  const held = await start(runIn(other));
  check("(d) critical pressure holds a run with a loaded model", critical.pausedWork === "all" && !started(held));
  check("(c) the run with the loaded model completes", (await finish(loaded))?.status === "completed");
  for (let sample = 0; sample < 4; sample += 1) {
    clock.moved += 3 * HOUR;
    await tick();
  }
  check("(d) a long wait neither fails nor stops the run", !started(held) && !reports.has(held));
  await freeMemory();
  await settle();
  check("(d) the held run starts after the pressure ends", started(held));
  check("(d) the held run completes", (await finish(held))?.status === "completed");

  pressure = "critical";
  await tick();
  const stopped = await start(runIn(folder));
  const cloud = await start(runIn(folder, { provider: "claude", model: "claude-sonnet-5" }));
  check(
    "(f) a cloud Builder in the same folder starts while an Ollama Builder waits",
    started(cloud) && !started(stopped),
  );
  check("(f) the cloud Builder completes", (await finish(cloud))?.status === "completed");
  check("(e) the stop reaches the waiting run", relay.stop("agent-1", stopped) === 1);
  await waitFor("the stopped report", () => reports.has(stopped));
  check("(e) a stop during the wait reports stopped", reports.get(stopped)?.status === "stopped", reports.get(stopped));
  check("(e) the stopped run never started", !started(stopped));
  await waitFor("the end of the runs", () => relay?.running().length === 0);
  check("(e) the stopped run left the relay", !relay.usesLocalModel());

  const disposed = await start(runIn(other));
  relay.dispose();
  await settle();
  check("(e) a dispose during the wait ends the run without a start", !started(disposed) && !reports.has(disposed));
  relay = null;
} catch (error) {
  failure = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  relay?.dispose();
  await new Promise((done) => setTimeout(done, 200));
  await Effect.runPromise(guard.stop());
  server.closeAllConnections();
  server.close();
  await rm(root, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(
    join(OUT, "report.json"),
    `${JSON.stringify({ passed: failure === null && checks.every((entry) => entry.passed), checks, unloads: fake.unloads, failure }, null, 2)}\n`,
  );
  const passed = checks.filter((entry) => entry.passed).length;
  const failed = checks.filter((entry) => !entry.passed).map((entry) => entry.name);
  process.stdout.write(
    `${failure === null && failed.length === 0 ? "PASS" : "FAIL"} builder Ollama memory: ${passed}/${checks.length} checks. Report: ${join(OUT, "report.json")}\n${[...failed, failure ?? ""].join("\n")}\n`,
  );
}
