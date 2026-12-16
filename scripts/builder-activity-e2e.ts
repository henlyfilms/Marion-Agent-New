import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isConversationWorkRun } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { BUILDER_BASE_RULE, readBuilderSkills } from "../src/backend/agent/builder-skills";
import type { CoderRunUsage } from "../src/backend/agent/personal-tools";
import { runBuilder, startBuilderThreadHarness, waitUntil } from "./builder-thread-fakes/harness";

const OUT = resolve(import.meta.dirname, "../.marion-build/builder-activity-e2e");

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

function kinds(usage: CoderRunUsage | null | undefined): string[] {
  return (usage?.activity ?? []).map((entry) => `${entry.kind}:${entry.status}:${entry.detail}`);
}

const harness = await startBuilderThreadHarness("marion-builder-activity");
const project = harness.repository("project");

function prompts(): string[] {
  return harness
    .fakeLog()
    .filter((entry) => entry.method === "session/prompt" && typeof entry.prompt === "string")
    .map((entry) => String(entry.prompt));
}

try {
  const relay = harness.relay();
  await Effect.runPromise(relay.load());

  await step("An Antigravity Builder thread shows its work and its answer on the card", async () => {
    const { report: final, progress } = await runBuilder(relay, harness.run(project, { newSession: true }));
    assert.equal(final.status, "completed");
    const shown = kinds(final.usage);
    assert.ok(shown.includes("command:done:Preparing workspace"), shown.join(" | "));
    assert.ok(
      shown.some((entry) => entry.startsWith("other:done:Read") && entry.includes("README.md")),
      shown.join(" | "),
    );
    assert.ok(shown.includes("note:done:OK from fake"), shown.join(" | "));
    assert.ok(
      shown.every((entry) => !entry.includes(":running:")),
      shown.join(" | "),
    );
    assert.ok(progress.length > 0 && progress.every((usage) => (usage.activity?.length ?? 0) <= 300));
    assert.equal(final.usage?.usage?.tokens.input, 11);
    assert.equal(final.usage?.usage?.tokens.output, 3);
    return { shown, updates: progress.length, tokens: final.usage?.usage?.tokens };
  });

  await step("A Claude Builder thread shows its answer on the card", async () => {
    const claudeProject = harness.repository("claude-project");
    const { report: final } = await runBuilder(
      relay,
      harness.run(claudeProject, { provider: "claude", model: "claude-opus-5-5" }),
    );
    assert.equal(final.status, "completed");
    const shown = kinds(final.usage);
    assert.ok(shown.includes("note:done:OK from fake Claude"), shown.join(" | "));
    return { shown };
  });

  await step("A Claude Builder shows a failed command, a file edit and its note on the card", async () => {
    const claudeWork = harness.repository("claude-activity");
    const { report: final } = await runBuilder(
      relay,
      harness.run(claudeWork, { provider: "claude", model: "claude-opus-5-5", prompt: "FAKE:ACTIVITY fix the notes" }),
    );
    assert.equal(final.status, "completed");
    const shown = kinds(final.usage);
    assert.ok(
      shown.some((entry) => entry.startsWith("command:failed:") && entry.includes("npm test")),
      shown.join(" | "),
    );
    assert.ok(
      shown.some((entry) => entry.startsWith("edit:done:") && entry.includes("notes.md")),
      shown.join(" | "),
    );
    assert.ok(shown.includes("note:done:Fixed the notes."), shown.join(" | "));
    return { shown };
  });

  await step("A Codex Builder shows a failed command, a file edit, its note and its tokens on the card", async () => {
    const codexWork = harness.repository("codex-activity");
    const { report: final } = await runBuilder(
      relay,
      harness.run(codexWork, { provider: "codex", model: "gpt-6.2-sol", prompt: "FAKE:ACTIVITY fix the notes" }),
    );
    assert.equal(final.status, "completed");
    const shown = kinds(final.usage);
    assert.ok(
      shown.some((entry) => entry.startsWith("command:failed:") && entry.includes("npm test")),
      shown.join(" | "),
    );
    assert.ok(
      shown.some((entry) => entry.startsWith("edit:done:") && entry.includes("notes.md")),
      shown.join(" | "),
    );
    assert.ok(shown.includes("note:done:NOTED"), shown.join(" | "));
    assert.ok((final.usage?.usage?.tokens.output ?? 0) > 0, JSON.stringify(final.usage?.usage));
    assert.equal(final.usage?.context?.window, 272_000);
    return { shown, tokens: final.usage?.usage?.tokens, context: final.usage?.context };
  });

  await step("Work shows live while the run works, and a stop settles it on the card", async () => {
    const liveProject = harness.repository("live-project");
    const seen: CoderRunUsage[] = [];
    const pending = runBuilder(relay, harness.run(liveProject, { prompt: "FAKE:WORK long task" }), 90_000, (usage) =>
      seen.push(usage),
    );
    await waitUntil(
      () => seen.some((usage) => kinds(usage).includes("command:running:Ran command")),
      60_000,
      "the running command on the card",
    );
    assert.ok(seen.every((usage) => usage.marionCodeThreadId !== undefined));
    relay.stop("agent-1");
    const { report: final } = await pending;
    assert.equal(final.status, "stopped");
    const shown = kinds(final.usage);
    assert.ok(shown.includes("command:stopped:Ran command"), shown.join(" | "));
    assert.ok(seen.length < 40, `The card got ${seen.length} updates.`);
    return { updates: seen.length, shown };
  });

  await step(
    "Cards with activity, a thread and a wait pass the IPC check, and a too-long list is refused",
    async () => {
      const card = {
        id: "run-1",
        kind: "coder",
        provider: "antigravity",
        model: null,
        effort: null,
        title: "Fix",
        folder: null,
        url: null,
        marionCodeThreadId: "thread:project:p:t",
        waitingForOwner: "rm -rf build",
        status: "running",
        startedAt: "2026-12-06T00:00:00.000Z",
        endedAt: null,
        steps: [],
        error: null,
        activity: [{ id: "note-1", kind: "note", detail: "Hi", status: "done" }],
      };
      assert.equal(isConversationWorkRun(card), true);
      assert.equal(isConversationWorkRun({ ...card, provider: "opencode" }), true);
      assert.equal(isConversationWorkRun({ ...card, waitingForOwner: 5 }), false);
      assert.equal(isConversationWorkRun({ ...card, marionCodeThreadId: "x".repeat(301) }), false);
      assert.equal(
        isConversationWorkRun({ ...card, activity: [{ id: "x", kind: "bogus", detail: "", status: "done" }] }),
        false,
      );
      const many = Array.from({ length: 301 }, (_, index) => ({
        id: `n${index}`,
        kind: "note",
        detail: "",
        status: "done",
      }));
      assert.equal(isConversationWorkRun({ ...card, activity: many }), false);
      return { ok: true };
    },
  );

  await step("A new Builder thread gets the Builder base and the owner's Builder skills once", async () => {
    const skills = join(harness.root, "Builder Skills");
    mkdirSync(join(skills, "lean-tests"), { recursive: true });
    writeFileSync(
      join(skills, "lean-tests", "SKILL.md"),
      '---\nname: Lean tests\ndescription: "Run only the tests for changed files."\n---\n\nRun the narrowest tests.\n',
    );
    mkdirSync(join(skills, "empty"), { recursive: true });
    const elsewhere = join(harness.root, "linked-skill");
    mkdirSync(elsewhere, { recursive: true });
    writeFileSync(
      join(elsewhere, "SKILL.md"),
      "---\r\nname: Linked\r\ndescription: >\r\n  Folded line one\r\n  and line two.\r\n---\r\n\r\nLinked body.\r\n",
    );
    symlinkSync(elsewhere, join(skills, "linked"));
    mkdirSync(join(skills, "pipe"), { recursive: true });
    execFileSync("mkfifo", [join(skills, "pipe", "SKILL.md")]);
    const found = await Effect.runPromise(readBuilderSkills(skills));
    assert.deepEqual(
      found.map((skill) => [skill.name, skill.description, skill.body]),
      [
        ["Lean tests", "Run only the tests for changed files.", "Run the narrowest tests."],
        ["Linked", "Folded line one and line two.", "Linked body."],
      ],
    );
    assert.deepEqual(await Effect.runPromise(readBuilderSkills(join(harness.root, "missing"))), []);
    const skilled = harness.relay({ builderSkillsDirectory: skills });
    await Effect.runPromise(skilled.load());
    const skillProject = harness.repository("skill-project");
    const before = prompts().length;
    await runBuilder(skilled, harness.run(skillProject, { prompt: "Fix it first." }));
    await runBuilder(skilled, harness.run(skillProject, { prompt: "Fix it again." }));
    const [first, second] = prompts().slice(before);
    assert.ok(first?.includes("Fix it first.") && second?.includes("Fix it again."));
    for (const text of [BUILDER_BASE_RULE, "Run the narrowest tests.", "Linked body."]) {
      assert.ok(first?.includes(text), `The new thread misses: ${text.slice(0, 40)}`);
      assert.ok(!second?.includes(text), `The resumed thread repeats: ${text.slice(0, 40)}`);
    }
    return { skills: found.length };
  });

  report.passed = true;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await harness.dispose();
}

process.stdout.write(`Builder activity E2E passed. Report: ${join(OUT, "report.json")}\n`);
