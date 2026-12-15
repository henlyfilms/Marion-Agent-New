import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import type { CoderRunUsage } from "../src/backend/agent/personal-tools";
import { runBuilder, startBuilderThreadHarness, waitUntil } from "./builder-thread-fakes/harness";

const OUT = resolve(import.meta.dirname, "../.marion-build/coder-headless-exit-e2e");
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

const harness = await startBuilderThreadHarness("marion-builder-exit");
const project = harness.repository("project");
const sharedState = join(harness.root, "shared-state");
mkdirSync(sharedState, { recursive: true });
const sharedPath = join(sharedState, "marion-coder-folders-v1.json");

function prompts(): number {
  return harness.fakeLog().filter((entry) => entry.method === "session/prompt").length;
}

try {
  const coder = harness.relay({ path: sharedPath });
  await Effect.runPromise(coder.load());

  await step("A run saves its thread, the next run resumes it, and new_session starts another thread", async () => {
    const first = await runBuilder(coder, harness.run(project));
    const second = await runBuilder(coder, harness.run(project));
    const fresh = await runBuilder(coder, harness.run(project, { newSession: true }));
    const [a, b, c] = [first, second, fresh].map((result) => result.report.usage?.marionCodeThreadId);
    assert.match(a ?? "", /^thread:/u);
    assert.equal(b, a);
    assert.notEqual(c, a);
    assert.equal(coder.threadFor("agent-1", "antigravity", project), c);
    return { first: a, resumed: b === a, fresh: c };
  });

  await step("A provider failure ends the run as failed and frees the folder", async () => {
    const { report: failed } = await runBuilder(coder, harness.run(project, { prompt: "FAKE:FAIL break" }));
    assert.equal(failed.status, "failed");
    assert.ok((failed.error ?? "").length > 0);
    await waitUntil(() => coder.running().length === 0 && !coder.folderBusy(project), 5_000, "the folder");
    return { error: failed.error };
  });

  await step("Quit stops the run in Marion Code and sends no report", async () => {
    const stopping = harness.relay({ path: sharedPath });
    await Effect.runPromise(stopping.load());
    let reported = false;
    let ended = false;
    const progress: CoderRunUsage[] = [];
    await Effect.runPromise(
      stopping.start(
        harness.run(project, { runId: "aaaaaaaaaaaaaaa5", prompt: "FAKE:WORK long task", newSession: true }),
        () =>
          Effect.sync(() => {
            reported = true;
          }),
        (usage) => void progress.push(usage),
        () => {
          ended = true;
        },
      ),
    );
    await waitUntil(
      () =>
        progress.some((usage) =>
          (usage.activity ?? []).some((entry) => entry.status === "running" && entry.detail === "Ran command"),
        ),
      DEADLINE_MS,
      "work in the run",
    );
    const cancelsBefore = harness.fakeLog().filter((entry) => entry.notification === "session/cancel").length;
    stopping.dispose();
    await waitUntil(() => ended, DEADLINE_MS, "the stopped run to end");
    await waitUntil(
      () => harness.fakeLog().filter((entry) => entry.notification === "session/cancel").length > cancelsBefore,
      15_000,
      "the cancel in the provider",
    );
    assert.equal(reported, false);
    return { reported, providerCancelled: true };
  });

  await step("Restart restores the interrupted Builder card without running the provider again", async () => {
    const before = prompts();
    const restarted = harness.relay({ path: sharedPath });
    await Effect.runPromise(restarted.load());
    const restored: string[] = [];
    const recover = () =>
      restarted.recoverInterrupted(({ recovery }) => Effect.sync(() => void restored.push(recovery.card.id)));
    await Effect.runPromise(recover());
    await Effect.runPromise(recover());
    assert.deepEqual(restored, ["aaaaaaaaaaaaaaa5"]);
    assert.equal(prompts(), before);
    return { restored, prompts: prompts() };
  });

  report.passed = true;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await harness.dispose();
}
process.stdout.write(`Builder thread exit E2E passed: ${report.steps.length} steps.\n`);
