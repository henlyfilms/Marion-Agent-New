import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { writeJsonFileAtomically } from "../src/backend/atomic-json-file";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { TeamStore } from "../src/main/team-store";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, ".openbot-build", "zero-filled-settings-e2e");
const ZEROS = "\0".repeat(4_096);

const root = await mkdtemp(join(tmpdir(), "openbot-zero-filled-"));
const results: { name: string; passed: boolean; detail: string | undefined }[] = [];

async function check(name: string, run: () => Promise<string | undefined>): Promise<void> {
  try {
    results.push({ name, passed: true, detail: await run() });
  } catch (cause) {
    results.push({ name, passed: false, detail: cause instanceof Error ? cause.message : String(cause) });
  }
}

async function setAsideCopies(directory: string, name: string): Promise<string[]> {
  return (await readdir(directory)).filter((entry) => entry.startsWith(`${name}.corrupt-`));
}

try {
  await check("zero-filled team file is moved aside and the store starts", async () => {
    const directory = join(root, "team");
    await mkdir(directory);
    const path = join(directory, "openbot-team-server-v2.json");
    await writeFile(path, ZEROS);
    const store = new TeamStore(path);
    await runCauseEffect(store.initialize());
    assert.equal(store.getIdentity(), null);
    const copies = await setAsideCopies(directory, "openbot-team-server-v2.json");
    assert.equal(copies.length, 1);
    assert.equal(await readFile(join(directory, copies[0] ?? ""), "utf8"), ZEROS);
    return copies[0];
  });

  await check("an atomic write leaves the complete file", async () => {
    const path = join(root, "atomic.json");
    const value = { version: 1, items: Array.from({ length: 1_000 }, (_, index) => index) };
    await runCauseEffect(writeJsonFileAtomically(path, value));
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), value);
    assert.deepEqual(
      (await readdir(root)).filter((entry) => entry.endsWith(".tmp")),
      [],
    );
    return undefined;
  });
} finally {
  await rm(root, { recursive: true, force: true });
  const passed = results.length === 6 && results.every((result) => result.passed);
  await mkdir(OUT, { recursive: true });
  await writeFile(join(OUT, "report.json"), `${JSON.stringify({ passed, results }, null, 2)}\n`);
  for (const result of results) {
    process.stdout.write(
      `${result.passed ? "PASS" : "FAIL"} ${result.name}${result.detail ? `: ${result.detail}` : ""}\n`,
    );
  }
  process.stdout.write(`${passed ? "PASS" : "FAIL"}: report in ${join(OUT, "report.json")}\n`);
  if (!passed) process.exitCode = 1;
}
