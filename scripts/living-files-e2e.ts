import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { redactPostText } from "@marion/logging";
import { Effect } from "effect";
import { reporterGuardApplies, roleAgentOfFolder, setAgentRoleSource } from "../src/backend/agent/reporter-build-guard";
import { promptInstructionsFile } from "../src/backend/agent/workspace-instructions";
import { instructionSplits } from "../src/backend/learning/instruction-splits";
import {
  LIVING_FILE_PROMPT_LIMITS,
  readInstructionSplit,
  readLivingFiles,
  restoreInstructionsFile,
  splitInstructionsFile,
  withLivingFilesLock,
} from "../src/backend/learning/living-files";
import { SelfBuildSessions } from "../src/main/marion-code/self-build-sessions";

const OUT = resolve(import.meta.dirname, "../.marion-build/living-files-e2e");
const root = await mkdtemp(join(tmpdir(), "marion-living-files-"));
const report: { checks: { name: string; passed: boolean; detail?: unknown; error?: string }[] } = { checks: [] };
let failed = 0;
let workspaces = 0;

async function check(name: string, run: () => Promise<unknown>): Promise<void> {
  try {
    const detail = await run();
    report.checks.push({ name, passed: true, detail });
    process.stdout.write(`PASS ${name}\n`);
  } catch (error) {
    failed += 1;
    const message = error instanceof Error ? error.message : String(error);
    report.checks.push({ name, passed: false, error: message });
    process.stdout.write(`FAIL ${name}: ${message}\n`);
  }
}

function workspace(): string {
  workspaces += 1;
  const path = join(root, `workspace-${workspaces}`);
  mkdirSync(path, { recursive: true });
  return path;
}

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);

async function promptText(path: string): Promise<string[]> {
  const { living, file } = await run(
    withLivingFilesLock(path, Effect.all({ living: readLivingFiles(path), file: promptInstructionsFile(path, []) })),
  );
  return [file?.text ?? "", ...living.map((entry) => entry.text)].map(redactPostText);
}

function lines(texts: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const text of texts)
    for (const line of text.split(/\r?\n/u)) {
      const key = line.trimEnd();
      if (key.length > 0) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  return counts;
}

function missingLines(before: readonly string[], after: readonly string[]): number {
  const kept = lines(after);
  let missing = 0;
  for (const [line, count] of lines(before)) missing += Math.max(0, count - (kept.get(line) ?? 0));
  return missing;
}

function bytes(path: string): Buffer {
  return readFileSync(path);
}

async function splitRoundTrip(path: string, original: Buffer) {
  const before = await promptText(path);
  const split = await run(splitInstructionsFile(path, new Date()));
  const after = await promptText(path);
  const missing = missingLines(before, after);
  const again = await run(splitInstructionsFile(path, new Date()));
  const restored = await run(restoreInstructionsFile(path, new Date()));
  const exact = bytes(join(path, "AGENTS.md")).equals(original);
  const livingLeft = ["SOUL.md", "USER.md", "MEMORY.md"].filter((name) => existsSync(join(path, name))).length;
  const third = (await run(splitInstructionsFile(path, new Date()))).status;
  return { split: split.status, again: again.status, restored: restored.status, missing, exact, livingLeft, third };
}

const FORCED_SECTIONS = [
  "",
  "## Decisions",
  "- Always ask before you send an email for the owner.",
  "- Never push to main.",
  "",
  "## About the owner",
  "The owner likes short answers. Mail: owner@example.com",
  "",
].join("\n");

try {
  await check("every real AGENTS.md: split keeps every prompt line, and undo gives back the exact bytes", async () => {
    const agentsRoot = join(homedir(), "Marion", "Agents");
    const sources = existsSync(agentsRoot)
      ? readdirSync(agentsRoot)
          .map((name) => join(agentsRoot, name, "AGENTS.md"))
          .filter((path) => existsSync(path))
      : [];
    const summary = {
      files: sources.length,
      symlinked: 0,
      bytesMin: Number.POSITIVE_INFINITY,
      bytesMax: 0,
      bytesTotal: 0,
      plain: { split: 0, notSplit: 0, other: 0, missingLines: 0, exactRestores: 0 },
      forced: { split: 0, notSplit: 0, other: 0, missingLines: 0, exactRestores: 0 },
    };
    for (const source of sources) {
      if (lstatSync(source).isSymbolicLink()) summary.symlinked += 1;
      const original = readFileSync(source);
      summary.bytesMin = Math.min(summary.bytesMin, original.length);
      summary.bytesMax = Math.max(summary.bytesMax, original.length);
      summary.bytesTotal += original.length;
      for (const variant of ["plain", "forced"] as const) {
        const path = workspace();
        const target = join(path, "AGENTS.md");
        if (variant === "plain") await copyFile(source, target);
        else writeFileSync(target, Buffer.concat([original, Buffer.from(FORCED_SECTIONS)]));
        const copy = bytes(target);
        const result = await splitRoundTrip(path, copy);
        const tally = summary[variant];
        if (result.split === "split") tally.split += 1;
        else if (result.split === "no-sections") tally.notSplit += 1;
        else tally.other += 1;
        tally.missingLines += result.missing;
        if (result.exact && result.livingLeft === 0) tally.exactRestores += 1;
        if (result.split === "split") {
          assert.equal(result.again, "already");
          assert.equal(result.restored, "restored");
          assert.equal(result.third, "already", "An agent is not split again after an undo.");
        }
      }
    }
    assert.ok(sources.length > 0, "Real AGENTS.md files were found.");
    assert.equal(summary.plain.missingLines + summary.forced.missingLines, 0, "No prompt line is lost.");
    assert.equal(summary.plain.exactRestores, sources.length, "Every plain copy is back byte for byte.");
    assert.equal(summary.forced.exactRestores, sources.length, "Every forced copy is back byte for byte.");
    assert.equal(summary.forced.split, sources.length, "Every forced copy was split.");
    return summary;
  });

  await check("a section over the prompt limit stays in AGENTS.md", async () => {
    const path = workspace();
    const notes = `## Notes\n${"- A long note that the owner wrote by hand.\n".repeat(400)}`;
    assert.ok(notes.length > LIVING_FILE_PROMPT_LIMITS.memory);
    const original = `# Bot\n\n## Rules\n- Be brief.\n\n${notes}\n## Lessons\n- Read the first error.\n`;
    writeFileSync(join(path, "AGENTS.md"), original);
    const before = await promptText(path);
    const split = await run(splitInstructionsFile(path, new Date()));
    assert.equal(split.status, "split");
    assert.ok(readFileSync(join(path, "AGENTS.md"), "utf8").includes(notes), "The long notes stay in AGENTS.md.");
    assert.ok(!readFileSync(join(path, "MEMORY.md"), "utf8").includes("## Notes"), "MEMORY.md has no notes.");
    assert.equal(missingLines(before, await promptText(path)), 0);
    return { notesCharacters: notes.length, memoryLimit: LIVING_FILE_PROMPT_LIMITS.memory };
  });

  await check("a living file that grows over its limit says so and gives its path", async () => {
    const path = workspace();
    writeFileSync(join(path, "MEMORY.md"), `- First.\n${"- Grown line.\n".repeat(2_000)}`);
    const [memory] = await run(readLivingFiles(path));
    assert.ok(memory, "MEMORY.md is read.");
    assert.equal(memory.truncated, true);
    assert.equal(memory.path, join(path, "MEMORY.md"));
    assert.ok(memory.text.length <= LIVING_FILE_PROMPT_LIMITS.memory);
    return { truncated: memory.truncated };
  });

  await check("ten thread starts at the same time split once and every one sees all lines", async () => {
    const path = workspace();
    const original = `# Bot\n\n## Identity\nYou are Pip.\n\n## Rules\n- Test first.\n\n## Memory\n- A fact.\n`;
    writeFileSync(join(path, "AGENTS.md"), original);
    const results = await Promise.all(
      Array.from({ length: 10 }, async () => {
        const split = await run(splitInstructionsFile(path, new Date()));
        return { status: split.status, prompt: await promptText(path) };
      }),
    );
    const statuses = results.map((result) => result.status);
    assert.equal(statuses.filter((status) => status === "split").length, 1);
    assert.equal(statuses.filter((status) => status === "already").length, 9);
    for (const result of results) assert.equal(missingLines([original], result.prompt), 0);
    const record = await run(readInstructionSplit(path));
    assert.equal(record._tag, "Some");
    const backups = readdirSync(join(path, ".marion", "backups"));
    assert.equal(backups.length, 1, "There is one backup.");
    return { statuses: [...new Set(statuses)], backups: backups.length };
  });

  await check("undo after the owner edited AGENTS.md keeps the edit and every moved line", async () => {
    const path = workspace();
    const original = `# Bot\n\n## Rules\n- Test first.\n\n## Decisions\n- Never deploy on Friday.\n\n## Preferences\n- Short replies.\n`;
    writeFileSync(join(path, "AGENTS.md"), original);
    assert.equal((await run(splitInstructionsFile(path, new Date()))).status, "split");
    const edited = `${readFileSync(join(path, "AGENTS.md"), "utf8")}- A rule added after the split.\n`;
    writeFileSync(join(path, "AGENTS.md"), edited);
    writeFileSync(join(path, "USER.md"), `${readFileSync(join(path, "USER.md"), "utf8")}- The bot learned this.\n`);
    const restored = await run(restoreInstructionsFile(path, new Date()));
    assert.equal(restored.status, "restored");
    if (restored.status !== "restored") throw new Error("not restored");
    assert.deepEqual(restored.keptEdited, ["USER.md"]);
    assert.ok(restored.editedCopy, "A copy of the edited file is kept.");
    assert.equal(readFileSync(restored.editedCopy, "utf8"), edited, "The copy has the edited bytes.");
    const now = readFileSync(join(path, "AGENTS.md"), "utf8");
    assert.ok(now.startsWith(edited), "The edited text stays first.");
    assert.ok(now.includes("- Never deploy on Friday."), "The moved section is back.");
    assert.ok(readFileSync(join(path, "USER.md"), "utf8").includes("The bot learned this."), "Edited USER.md stays.");
    assert.ok(!existsSync(join(path, "MEMORY.md")), "Unchanged MEMORY.md is removed.");
    const prompt = await promptText(path);
    assert.equal(missingLines([original], prompt), 0, "No line of the first file is lost.");
    assert.equal(missingLines([edited], prompt), 0, "No line of the edited file is lost.");
    assert.equal((await run(splitInstructionsFile(path, new Date()))).status, "already");
    const record = await run(readInstructionSplit(path));
    assert.ok(record._tag === "Some" && record.value.editedCopy !== null && record.value.restoredAt !== null);
    return { keptEdited: restored.keptEdited };
  });

  await check("CRLF, symlinked, read-only and missing files do not break a thread start", async () => {
    const crlf = workspace();
    const crlfText = Buffer.from("# Bot\r\n\r\n## Rules\r\n- One.\r\n\r\n## Notes\r\n- A note.\r\n");
    writeFileSync(join(crlf, "AGENTS.md"), crlfText);
    const crlfResult = await splitRoundTrip(crlf, crlfText);
    assert.equal(crlfResult.split, "split");
    assert.equal(crlfResult.missing, 0);
    assert.ok(crlfResult.exact);

    const linked = workspace();
    writeFileSync(join(linked, "real.md"), "## Notes\n- A note.\n");
    symlinkSync(join(linked, "real.md"), join(linked, "AGENTS.md"));
    assert.equal((await run(splitInstructionsFile(linked, new Date()))).status, "no-file");
    symlinkSync(join(linked, "real.md"), join(linked, "MEMORY.md"));
    assert.equal((await run(readLivingFiles(linked))).length, 1, "A symlinked living file inside the folder is read.");

    const readOnly = workspace();
    writeFileSync(join(readOnly, "AGENTS.md"), "## Notes\n- A note.\n");
    chmodSync(join(readOnly, "AGENTS.md"), 0o444);
    assert.equal((await run(splitInstructionsFile(readOnly, new Date()))).status, "read-only");
    assert.equal(readFileSync(join(readOnly, "AGENTS.md"), "utf8"), "## Notes\n- A note.\n");

    const lockedFolder = workspace();
    writeFileSync(join(lockedFolder, "AGENTS.md"), "## Notes\n- A note.\n");
    chmodSync(lockedFolder, 0o555);
    const lockedStatus = (await run(splitInstructionsFile(lockedFolder, new Date()))).status;
    chmodSync(lockedFolder, 0o755);
    assert.equal(lockedStatus, "read-only");

    const unreadable = workspace();
    writeFileSync(join(unreadable, "MEMORY.md"), "- A fact.\n");
    chmodSync(join(unreadable, "MEMORY.md"), 0o000);
    const unreadableFiles = await run(readLivingFiles(unreadable));
    chmodSync(join(unreadable, "MEMORY.md"), 0o600);
    assert.equal(unreadableFiles.length, 0);

    const missing = workspace();
    assert.equal((await run(splitInstructionsFile(missing, new Date()))).status, "no-file");
    assert.deepEqual(await run(readLivingFiles(missing)), []);
    return { crlf: crlfResult.split, lockedStatus };
  });

  await check("the file mode of AGENTS.md stays the same after split and undo", async () => {
    const path = workspace();
    writeFileSync(join(path, "AGENTS.md"), "# Bot\n\n## Rules\n- One.\n\n## Notes\n- A note.\n");
    chmodSync(join(path, "AGENTS.md"), 0o644);
    await run(splitInstructionsFile(path, new Date()));
    const afterSplit = lstatSync(join(path, "AGENTS.md")).mode & 0o777;
    await run(restoreInstructionsFile(path, new Date()));
    const afterUndo = lstatSync(join(path, "AGENTS.md")).mode & 0o777;
    assert.equal(afterSplit, 0o644);
    assert.equal(afterUndo, 0o644);
    return { afterSplit: afterSplit.toString(8), afterUndo: afterUndo.toString(8) };
  });

  await check("the Learning history lists a split and its Undo restores it once", async () => {
    const path = workspace();
    const original = Buffer.from("# Bot\n\n## Rules\n- One.\n\n## Lessons learned\n- A lesson.\n");
    writeFileSync(join(path, "AGENTS.md"), original);
    await run(splitInstructionsFile(path, new Date("2026-12-15T10:00:00.000Z")));
    const source = instructionSplits(() => [
      { id: "pip", workspacePath: path },
      { id: "plain", workspacePath: workspace() },
    ]);
    const listed = await run(source.list());
    assert.deepEqual(
      listed.map((entry) => [entry.agentId, entry.files, entry.restoredAt]),
      [["pip", ["MEMORY.md"], null]],
    );
    assert.deepEqual(await run(source.undo("pip")), { ok: true });
    assert.ok(bytes(join(path, "AGENTS.md")).equals(original));
    assert.deepEqual(await run(source.undo("pip")), { ok: false, reason: "decided" });
    assert.deepEqual(await run(source.undo("nobody")), { ok: false, reason: "missing" });
    const [after] = await run(source.list());
    assert.ok(after?.restoredAt, "The history shows the undo.");
    return { listed: listed.length };
  });

  await check("a folder shared by a Builder and a Reporter counts as Reporter unless the agent is known", async () => {
    const shared = workspace();
    const agents = [
      { id: "builder", workspacePath: shared, roleMode: "builder_reporter" },
      { id: "reporter", workspacePath: shared, roleMode: "reporter" },
      { id: "alone", workspacePath: workspace(), roleMode: "builder" },
    ] as const;
    setAgentRoleSource({
      roleOf: ({ agentId, cwd }) =>
        (agents.find((agent) => agent.id === agentId) ?? (cwd ? roleAgentOfFolder(agents, cwd) : undefined))?.roleMode,
      reporterUses: () => true,
    });
    assert.equal(reporterGuardApplies({ cwd: shared }), true, "The shared folder fails closed.");
    assert.equal(reporterGuardApplies({ agentId: "builder", cwd: shared }), false, "The known Builder may edit.");
    assert.equal(reporterGuardApplies({ agentId: "reporter", cwd: shared }), true);
    assert.equal(reporterGuardApplies({ cwd: agents[2].workspacePath }), false);
    assert.equal(reporterGuardApplies({ agentId: "gone", cwd: shared }), true, "An unknown id uses the folder.");
    return { agents: agents.length };
  });

  await check("a slow Marion Code server does not pile up heartbeats", async () => {
    let calls = 0;
    let slow = true;
    const slowFetch: typeof fetch = Object.assign(
      async () => {
        calls += 1;
        if (slow) await new Promise((done) => setTimeout(done, 200));
        return new Response(JSON.stringify({ status: "pending" }), { status: 200 });
      },
      { preconnect: fetch.preconnect },
    );
    const sessions = new SelfBuildSessions({
      connection: () => Effect.succeed({ baseUrl: "http://127.0.0.1:9", token: "test" }),
      path: join(root, "self-build.json"),
      fetch: slowFetch,
      heartbeatMs: 10,
    });
    for (const index of [1, 2, 3])
      sessions.started(
        {
          runId: `run-${index}`,
          provider: "codex",
          sessionId: `session-${index}`,
          turn: null,
          cwd: root,
          repository: root,
          title: `Run ${index}`,
          model: null,
          effort: null,
        },
        [],
      );
    await new Promise((done) => setTimeout(done, 2_000));
    const sentWhileSlow = calls;
    slow = false;
    await sessions.idle();
    const backlog = calls - sentWhileSlow;
    sessions.dispose();
    await sessions.idle();
    assert.ok(backlog <= 6, `${backlog} sends waited behind the slow server.`);
    return { sentWhileSlow, backlog, heartbeatsQueuedWithoutCoalescing: Math.round((3 * 2_000) / 10) };
  });
} finally {
  await rm(root, { recursive: true, force: true }).catch((error: unknown) => {
    process.stdout.write(
      `Could not remove the test folder: ${error instanceof Error ? error.message : String(error)}\n`,
    );
  });
}

mkdirSync(OUT, { recursive: true });
await writeFile(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
const passed = report.checks.length - failed;
process.stdout.write(
  `${failed === 0 ? "PASS" : "FAIL"} ${passed}/${report.checks.length} ${join(OUT, "report.json")}\n`,
);
process.exit(failed === 0 ? 0 : 1);
