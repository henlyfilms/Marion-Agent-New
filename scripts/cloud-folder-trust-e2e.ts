import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Effect, Result } from "effect";
import { launchCloudSession } from "../src/main/cloud-session-cli";

const OUT = resolve(import.meta.dirname, "../.marion-build/cloud-folder-trust-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-cloud-trust-"));
const folder = join(root, "Videogame");
mkdirSync(folder);

const report: { passed: boolean; steps: Array<{ name: string; passed: boolean; error?: string }> } = {
  passed: false,
  steps: [],
};

async function step(name: string, run: () => Promise<void>): Promise<void> {
  process.stdout.write(`- ${name}\n`);
  try {
    await run();
    report.steps.push({ name, passed: true });
  } catch (error) {
    report.steps.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
    throw error;
  }
}

function fakeClaude(name: string, acceptsEnter: boolean): string {
  const path = join(root, name);
  writeFileSync(
    path,
    `#!/usr/bin/env node
const prompt = "\\u001b[2J\\u001b[1;1HQuick safety check: Is this a project you created or one you trust?\\u001b[3;1Hfolderfirst. ClaudeCode'llbeabletoread,edit,andexecutefileshere.\\n";
process.stdout.write(prompt);
process.stdin.on("data", (chunk) => {
  if (${acceptsEnter} && chunk.toString().includes("\\r")) {
    process.stdout.write("Created https://claude.ai/code/session_01TrustedFolderRun\\n");
    setTimeout(() => process.exit(0), 50);
  } else {
    process.stdout.write(prompt);
  }
});
`,
  );
  chmodSync(path, 0o755);
  return path;
}

try {
  await step("Answers the folder trust prompt once and returns the cloud session link", async () => {
    const result = await Effect.runPromise(
      Effect.result(launchCloudSession(fakeClaude("claude-accepts", true), ["--cloud", "goal"], folder, 15_000)),
    );
    assert.ok(Result.isSuccess(result), "The launch did not give a link.");
    assert.equal(result.success, "https://claude.ai/code/session_01TrustedFolderRun");
  });

  await step("Stops with a clear message when the prompt comes back after the answer", async () => {
    const result = await Effect.runPromise(
      Effect.result(launchCloudSession(fakeClaude("claude-refuses", false), ["--cloud", "goal"], folder, 15_000)),
    );
    assert.ok(Result.isFailure(result));
    assert.match(result.failure.detail, /does not trust/);
    assert.equal(result.failure.retryable, false);
  });
  report.passed = true;
} finally {
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await rm(root, { recursive: true, force: true });
}
process.stdout.write(`Report: ${join(OUT, "report.json")}\n`);
