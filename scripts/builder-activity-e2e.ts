import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { isConversationWorkRun } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { BUILDER_BASE_RULE, readBuilderSkills } from "../src/backend/agent/builder-skills";
import type { CoderRunReport, CoderRunStart, CoderRunUsage } from "../src/backend/agent/personal-tools";
import { coderCommand, spawnCoderProcess } from "../src/main/coder-cli";
import { CoderRelay, liveCoderProgress } from "../src/main/coder-relay";

const OUT = resolve(import.meta.dirname, "../.marion-build/builder-activity-e2e");
const DEADLINE_MS = 30_000;
const root = realpathSync(await mkdtemp(join(tmpdir(), "marion-builder-activity-")));
const bin = join(root, "bin");
const project = join(root, "project");
const state = join(root, "state");
for (const folder of [bin, project, state]) mkdirSync(folder, { recursive: true });

const CLAUDE_LINES = [
  { type: "system", subtype: "init", session_id: "s-1", model: "claude-opus-5-5" },
  { type: "assistant", message: { content: [{ type: "text", text: "I will run the tests first." }] } },
  {
    type: "assistant",
    message: {
      content: [
        { type: "tool_use", id: "t1", name: "Bash", input: { command: "bun test", description: "Run the tests" } },
      ],
    },
  },
  {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "t1", is_error: true, content: "1 failed" }] },
  },
  {
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "t2", name: "Read", input: { file_path: "/repo/src/app/main.ts" } }] },
  },
  {
    type: "assistant",
    parent_tool_use_id: "t9",
    message: { content: [{ type: "tool_use", id: "sub1", name: "Bash", input: { command: "ls" } }] },
  },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2", content: "ok" }] } },
  {
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "t3", name: "Edit", input: { file_path: "/repo/src/app/main.ts" } }] },
  },
  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t3", content: "ok" }] } },
  { type: "assistant", message: { content: [{ type: "text", text: "The fix is in. All tests pass now." }] } },
  {
    type: "result",
    subtype: "success",
    is_error: false,
    result: "Fixed the failing test.",
    session_id: "s-1",
    usage: { input_tokens: 10, cache_read_input_tokens: 4000, output_tokens: 5 },
  },
];

const CODEX_LINES = [
  { type: "thread.started", thread_id: "th-1" },
  { type: "item.started", item: { id: "i1", type: "command_execution", command: "npm test", status: "in_progress" } },
  { type: "item.completed", item: { id: "i1", type: "command_execution", command: "npm test", exit_code: 1 } },
  { type: "item.completed", item: { id: "i2", type: "agent_message", text: "One test fails. I will fix it." } },
  { type: "item.completed", item: { id: "i3", type: "file_change", changes: [{ path: "/repo/src/x.ts" }] } },
  { type: "item.completed", item: { id: "i4", type: "agent_message", text: "Done." } },
  { type: "turn.completed", usage: { input_tokens: 10, cached_input_tokens: 0, output_tokens: 5 } },
];

function fakeCli(name: string, lines: readonly unknown[], pauseAfter: number) {
  const body = lines
    .map((line, index) => {
      const json = JSON.stringify(line).replaceAll("'", "'\\''");
      const pause = index === pauseAfter ? "\nsleep 3" : "\nsleep 0.05";
      return `printf '%s\\n' '${json}'${pause}`;
    })
    .join("\n");
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

fakeCli("claude", CLAUDE_LINES, 2);
fakeCli("codex", CODEX_LINES, 1);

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

function withDeadline<T>(promise: Promise<T>, what: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, fail) => {
    timer = setTimeout(() => fail(new Error(`Timed out waiting for ${what}.`)), DEADLINE_MS);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

function runOf(runId: string, provider: "claude" | "codex"): CoderRunStart {
  const model = provider === "claude" ? "claude-opus-5-5" : "gpt-6.2-sol";
  return {
    runId,
    agentId: "greek",
    provider,
    model,
    effort: "medium",
    folder: project,
    prompt: "Fix the failing test.",
    newSession: true,
    label: `${provider} in project`,
    mcpServers: {},
    addDirs: [],
  };
}

async function runWithProgress(relay: CoderRelay, run: CoderRunStart) {
  const updates: { at: number; usage: CoderRunUsage }[] = [];
  const startedAt = Date.now();
  let finished: (value: CoderRunReport) => void = () => undefined;
  const reported = new Promise<CoderRunReport>((done) => {
    finished = done;
  });
  await Effect.runPromise(
    relay.start(
      run,
      (value) => Effect.sync(() => finished(value)),
      (usage) => updates.push({ at: Date.now() - startedAt, usage }),
    ),
  );
  const final = await withDeadline(reported, `the ${run.provider} report`);
  return { updates, final };
}

function kinds(usage: CoderRunUsage | null | undefined) {
  return (usage?.activity ?? []).map((entry) => `${entry.kind}:${entry.status}:${entry.detail}`);
}

try {
  const relay = new CoderRelay({
    path: join(state, "approvals.json"),
    stateDirectory: state,
    runner: spawnCoderProcess,
    environment: () => ({ PATH: [bin, process.env.PATH ?? ""].join(delimiter) }),
  });

  await step("A Claude Builder shows its notes, commands, failed attempts and file work live", async () => {
    const { updates, final } = await runWithProgress(relay, runOf("bbbbbbbbbbbbbbb1", "claude"));
    assert.equal(final.status, "completed");
    const during = updates.find((update) => (update.usage.activity ?? []).some((entry) => entry.kind === "command"));
    assert.ok(during, "No live update showed the command.");
    assert.ok(during.at < 2_500, `The running command showed late (${during.at} ms), during a quiet pause.`);
    assert.deepEqual(kinds(final.usage), [
      "note:done:I will run the tests first.",
      "command:failed:Run the tests",
      "read:done:app/main.ts",
      "edit:done:app/main.ts",
      "note:done:The fix is in. All tests pass now.",
    ]);
    return { updates: updates.length, firstCommandAtMs: during.at };
  });

  await step("A Codex Builder shows failed commands, notes and file changes", async () => {
    const { updates, final } = await runWithProgress(relay, runOf("bbbbbbbbbbbbbbb2", "codex"));
    assert.equal(final.status, "completed");
    const during = updates.find((update) => (update.usage.activity ?? []).some((entry) => entry.kind === "command"));
    assert.ok(during, "No live update showed the command.");
    assert.ok(during.at < 2_500, `The running command showed late (${during.at} ms).`);
    assert.deepEqual(kinds(final.usage), [
      "command:failed:npm test",
      "note:done:One test fails. I will fix it.",
      "edit:done:src/x.ts",
      "note:done:Done.",
    ]);
    return { updates: updates.length };
  });

  await step("Live updates are throttled, and the last one arrives after a quiet gap", async () => {
    let clock = 0;
    const shown: number[] = [];
    const live = liveCoderProgress(
      { provider: "claude", model: "claude-opus-5-5" },
      (usage) => shown.push(usage.activity?.length ?? 0),
      () => clock,
    );
    const feed = (line: unknown) => live.onStdout(`${JSON.stringify(line)}\n`);
    try {
      feed(CLAUDE_LINES[1]);
      clock = 100;
      feed(CLAUDE_LINES[2]);
      assert.deepEqual(shown, [1]);
      clock = 1_600;
      await new Promise((done) => setTimeout(done, 1_600));
    } finally {
      live.stop();
    }
    assert.equal(shown.at(-1), 2, "The trailing update never arrived.");
    return { shown };
  });

  await step("Cards with activity pass the IPC check, and a too-long list is refused", async () => {
    const card = {
      id: "run-1",
      kind: "coder",
      provider: "claude",
      model: null,
      effort: null,
      title: "Fix",
      folder: null,
      url: null,
      status: "running",
      startedAt: "2026-12-06T00:00:00.000Z",
      endedAt: null,
      steps: [],
      error: null,
      activity: [{ id: "note-1", kind: "note", detail: "Hi", status: "done" }],
    };
    assert.equal(isConversationWorkRun(card), true);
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
  });

  await step("Every Builder CLI gets the Builder base and the owner's Builder skills", async () => {
    const skills = join(root, "Builder Skills");
    mkdirSync(join(skills, "lean-tests"), { recursive: true });
    writeFileSync(
      join(skills, "lean-tests", "SKILL.md"),
      '---\nname: Lean tests\ndescription: "Run only the tests for changed files."\n---\n\nRun the narrowest tests.\n',
    );
    mkdirSync(join(skills, "empty"), { recursive: true });
    const elsewhere = join(root, "linked-skill");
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
    assert.deepEqual(await Effect.runPromise(readBuilderSkills(join(root, "missing"))), []);
    for (const provider of ["claude", "codex", "gemini"] as const) {
      const command = coderCommand({
        provider,
        model: "m",
        effort: "medium",
        prompt: "Fix it.",
        resumeId: null,
        builderSkills: found,
      });
      const text = command.args.join("\n");
      assert.ok(text.includes(BUILDER_BASE_RULE), `${provider} misses the Builder base.`);
      for (const body of ["Run the narrowest tests.", "Linked body."])
        assert.ok(text.includes(body), `${provider} misses a Builder skill.`);
    }
    return { skills: found.length };
  });

  report.passed = true;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}

process.stdout.write(`Builder activity E2E passed. Report: ${join(OUT, "report.json")}\n`);
