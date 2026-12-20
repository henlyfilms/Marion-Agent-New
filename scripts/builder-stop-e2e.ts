import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import type { CoderRunReport, CoderRunStart, CoderRunUsage } from "../src/backend/agent/personal-tools";
import { endWorkRun, startWorkRun } from "../src/backend/agent/work-run-cards";
import type { CoderRelay } from "../src/main/coder-relay";
import { startBuilderThreadHarness, waitUntil } from "./builder-thread-fakes/harness";

const OUT = resolve(import.meta.dirname, "../.marion-build/builder-stop-e2e");
const DEADLINE_MS = 60_000;

interface Step {
  name: string;
  passed: boolean;
  detail?: unknown;
  error?: string;
}

const report: { passed: boolean; steps: Step[] } = { passed: false, steps: [] };

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  process.stdout.write(`- ${name}\n`);
  try {
    const value = await run();
    report.steps.push({ name, passed: true, detail: value });
    return value;
  } catch (error) {
    report.steps.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

function withDeadline<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}.`)), DEADLINE_MS);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

const harness = await startBuilderThreadHarness("marion-builder-stop");
const project = harness.repository("project");
const other = harness.repository("other");

function runOf(runId: string, agentId: string, folder = project): CoderRunStart {
  return harness.run(folder, { runId, agentId, prompt: "FAKE:WORK Audit the scenes and fix the loaders." });
}

async function start(target: CoderRelay, run: CoderRunStart) {
  let finished: (report: CoderRunReport) => void = () => undefined;
  let ended: () => void = () => undefined;
  const progress: CoderRunUsage[] = [];
  const reported = new Promise<CoderRunReport>((done) => {
    finished = done;
  });
  const terminal = new Promise<void>((done) => {
    ended = done;
  });
  await Effect.runPromise(
    target.start(
      run,
      (value) => Effect.sync(() => finished(value)),
      (usage) => void progress.push(usage),
      () => ended(),
    ),
  );
  const working = () =>
    waitUntil(
      () =>
        progress.some((usage) =>
          (usage.activity ?? []).some((entry) => entry.status === "running" && entry.detail === "Ran command"),
        ),
      DEADLINE_MS,
      `work in run ${run.runId}`,
    );
  return { reported, terminal, working };
}

function cancels(): number {
  return harness.fakeLog().filter((entry) => entry.notification === "session/cancel").length;
}

try {
  const builders = harness.relay();
  await Effect.runPromise(builders.load());

  await step("The owner stops a running Builder: it reports stopped and the provider turn is cancelled", async () => {
    const { reported, terminal, working } = await start(builders, runOf("a000000000000001", "barry"));
    await working();
    const before = cancels();
    assert.equal(builders.stop("barry"), 1);
    const result = await withDeadline(reported, "the stopped report");
    await withDeadline(terminal, "the stopped run to end");
    assert.equal(result.status, "stopped");
    assert.equal(result.error, null);
    assert.equal(builders.running().length, 0);
    await waitUntil(() => cancels() > before, 15_000, "the cancel in the provider");
    assert.match(result.usage?.marionCodeThreadId ?? "", /^thread:/u);
    return { status: result.status, threadId: result.usage?.marionCodeThreadId };
  });

  await step("Stop by run id stops that run", async () => {
    const { reported, working } = await start(builders, runOf("a000000000000002", "barry"));
    await working();
    assert.equal(builders.stop("barry", "a000000000000009"), 0);
    assert.equal(builders.stop("barry", "a000000000000002"), 1);
    const result = await withDeadline(reported, "the stopped report");
    assert.equal(result.status, "stopped");
    return { status: result.status };
  });

  await step("A Builder that waits for its folder stops at once", async () => {
    const first = await start(builders, runOf("a000000000000003", "lucy"));
    await first.working();
    const second = await start(builders, runOf("a000000000000004", "lucy"));
    assert.equal(builders.folderBusy(project), true);
    assert.equal(builders.stop("lucy", "a000000000000004"), 1);
    const queued = await withDeadline(second.reported, "the queued stopped report");
    assert.equal(queued.status, "stopped");
    assert.equal(queued.usage, null);
    assert.equal(
      builders.running().some((run) => run.runId === "a000000000000003"),
      true,
    );
    assert.equal(builders.stop("lucy"), 1);
    const running = await withDeadline(first.reported, "the first stopped report");
    assert.equal(running.status, "stopped");
    return { queued: queued.status, running: running.status };
  });

  await step("Stop only touches the named agent's Builders", async () => {
    const kept = await start(builders, runOf("a000000000000005", "nina", other));
    await kept.working();
    assert.equal(builders.stop("barry"), 0);
    assert.equal(
      builders.running().some((run) => run.runId === "a000000000000005"),
      true,
    );
    builders.stop("nina");
    const result = await withDeadline(kept.reported, "the kept run report");
    return { status: result.status };
  });

  await step("A stopped card shows the stop step and keeps its start time", async () => {
    const card = startWorkRun({
      id: "card-stop",
      kind: "coder",
      provider: "claude",
      model: "claude-opus-5-5",
      effort: "medium",
      title: "Audit the scenes",
      folder: project,
      step: { kind: "start", detail: project },
    });
    const stoppedAt = new Date(Date.parse(card.startedAt) + 90_000);
    const ended = endWorkRun(card, { status: "stopped", error: null }, stoppedAt);
    assert.equal(ended.status, "stopped");
    assert.equal(ended.startedAt, card.startedAt);
    assert.equal(ended.endedAt, stoppedAt.toISOString());
    assert.equal(ended.steps.at(-1)?.kind, "stop");
    return { startedAt: ended.startedAt, endedAt: ended.endedAt };
  });

  report.passed = true;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await harness.dispose();
}
process.stdout.write(`Builder stop E2E passed: ${report.steps.length} steps.\n`);
