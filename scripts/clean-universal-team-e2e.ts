import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  CleanupRefused,
  cleanUniversalTeam,
  REMOVED_MEMORY_IDS,
  REMOVED_SKILL_IDS,
  UNPINNED_SKILL_IDS,
} from "./clean-universal-team";
import { readScriptArguments } from "./script-arguments";

const USAGE = `Usage: bun scripts/clean-universal-team-e2e.ts --backup <folder>

Copies the Marion Agent data folder and the Builder Skills folder from a backup into a temporary
folder, and runs scripts/clean-universal-team.ts on the copy only.

  --backup  A folder that holds "Marion Agent Next" and "Builder Skills".`;

const TEAM_FILE = "marion-universal-team-v1.json";
const [REMOVED_SKILL] = REMOVED_SKILL_IDS;
const [UNPINNED_SKILL] = UNPINNED_SKILL_IDS;

const parsed = readScriptArguments({ usage: USAGE, options: { backup: { type: "string" } } });
if (!parsed) process.exit(0);
const backupArgument = parsed.values.backup;
if (!backupArgument) {
  process.stderr.write(`${USAGE}\n`);
  process.exit(2);
}
const source = resolve(backupArgument);

const report: Array<{ name: string; passed: boolean; result?: Record<string, string>; error?: string }> = [];

async function step(name: string, run: () => Promise<Record<string, string>>) {
  try {
    report.push({ name, passed: true, result: await run() });
  } catch (error) {
    report.push({ name, passed: false, error: error instanceof Error ? error.message : String(error) });
  }
}

function lockEntry(skillId: string, slug: string) {
  return {
    skillId,
    slug,
    name: slug,
    version: 1,
    bundleSha256: "0".repeat(64),
    receiptId: `receipt-${slug}`,
    files: { "SKILL.md": "0".repeat(64) },
  };
}

async function installCopy(workspace: string, slug: string) {
  for (const folder of [".agents/skills", ".claude/skills"]) {
    await mkdir(join(workspace, folder, slug), { recursive: true });
    await writeFile(join(workspace, folder, slug, "SKILL.md"), `---\nname: ${slug}\ndescription: copy\n---\n`);
  }
}

const root = await mkdtemp(join(tmpdir(), "marion-clean-universal-team-"));
const userData = join(root, "Marion Agent Next");
const builderSkills = join(root, "Builder Skills");
const backupRoot = join(root, "Backups");
const workspaces = join(root, "Agents");
const lines: string[] = [];
const options = {
  userData,
  builderSkills,
  backupRoot,
  dryRun: false,
  print: (line: string) => {
    lines.push(line);
    process.stdout.write(`${line}\n`);
  },
};

try {
  const sourceData = join(source, "Marion Agent Next");
  await mkdir(join(userData, "local-skills"), { recursive: true });
  await cp(join(sourceData, TEAM_FILE), join(userData, TEAM_FILE));
  for (const skillId of [...REMOVED_SKILL_IDS, ...UNPINNED_SKILL_IDS])
    await cp(join(sourceData, "local-skills", skillId), join(userData, "local-skills", skillId), { recursive: true });
  await cp(join(sourceData, "marion.db"), join(userData, "marion.db"));
  await cp(join(source, "Builder Skills"), builderSkills, { recursive: true });
  const database = new Database(join(userData, "marion.db"));
  database.run(
    "UPDATE projection_agents SET agent_json = json_set(agent_json, '$.workspacePath', ?1 || '/' || agent_id)",
    [workspaces],
  );
  const agentIds = database
    .query<{ agent_id: string }, []>("SELECT agent_id FROM projection_agents ORDER BY agent_id LIMIT 2")
    .all()
    .map((row) => row.agent_id);
  database.run("PRAGMA wal_checkpoint(TRUNCATE)");
  database.close();
  for (const suffix of ["-wal", "-shm"]) await rm(join(userData, `marion.db${suffix}`), { force: true });
  assert.equal(agentIds.length, 2, "The backup has at least two bots.");
  for (const agentId of agentIds) {
    const workspace = join(workspaces, agentId);
    await installCopy(workspace, "token-optimizer");
    await installCopy(workspace, "prompt-engineering");
    await mkdir(join(workspace, ".marion"), { recursive: true });
    await writeFile(
      join(workspace, ".marion/skills-lock.json"),
      `${JSON.stringify({
        version: 1,
        skills: {
          [REMOVED_SKILL ?? ""]: lockEntry(REMOVED_SKILL ?? "", "token-optimizer"),
          [UNPINNED_SKILL ?? ""]: lockEntry(UNPINNED_SKILL ?? "", "prompt-engineering"),
        },
      })}\n`,
    );
  }
  const teamBefore = await readFile(join(userData, TEAM_FILE), "utf8");

  await step("refuses while the app runs on the data", async () => {
    const lock = join(userData, "SingletonLock");
    await symlink(`${hostname()}-${process.pid}`, lock);
    try {
      await assert.rejects(cleanUniversalTeam(options), CleanupRefused);
    } finally {
      await rm(lock, { force: true });
    }
    assert.equal(await readFile(join(userData, TEAM_FILE), "utf8"), teamBefore);
    return { refused: "yes", teamFile: "unchanged" };
  });

  await step("a dry run prints each change and changes nothing", async () => {
    const result = await cleanUniversalTeam({ ...options, dryRun: true });
    assert.equal(result.backup, null);
    assert.equal(await readFile(join(userData, TEAM_FILE), "utf8"), teamBefore);
    assert.equal(lines.filter((line) => line.startsWith("  would: ")).length, result.changes.length);
    return { changes: String(result.changes.length) };
  });

  await step("the run backs up first, then removes exactly the listed ids", async () => {
    const result = await cleanUniversalTeam(options);
    assert.ok(result.backup);
    const backupTeam = await readFile(join(result.backup, "user-data", TEAM_FILE), "utf8");
    assert.equal(backupTeam, teamBefore);
    const before = JSON.parse(teamBefore);
    const after = JSON.parse(await readFile(join(userData, TEAM_FILE), "utf8"));
    const dropped = new Set<string>([...REMOVED_SKILL_IDS, ...UNPINNED_SKILL_IDS]);
    assert.deepEqual(
      after.skillIds,
      before.skillIds.filter((id: string) => !dropped.has(id)),
    );
    const droppedMemories = new Set<string>(REMOVED_MEMORY_IDS);
    assert.deepEqual(
      after.memories,
      before.memories.filter((memory: { id: string }) => !droppedMemories.has(memory.id)),
    );
    const library = await readdir(join(userData, "local-skills"));
    assert.deepEqual(library, [...UNPINNED_SKILL_IDS]);
    for (const skillId of REMOVED_SKILL_IDS)
      assert.deepEqual(
        await readdir(join(result.backup, "user-data/local-skills", skillId)).then((x) => x.length > 0),
        true,
      );
    assert.deepEqual(await readdir(builderSkills), []);
    assert.deepEqual(await readdir(join(result.backup, "builder-skills")), ["builder-token-optimizer"]);
    for (const agentId of agentIds) {
      const workspace = join(workspaces, agentId);
      const lock = JSON.parse(await readFile(join(workspace, ".marion/skills-lock.json"), "utf8"));
      assert.deepEqual(Object.keys(lock.skills), [...UNPINNED_SKILL_IDS]);
      assert.deepEqual(await readdir(join(workspace, ".claude/skills")), ["prompt-engineering"]);
      assert.deepEqual(await readdir(join(workspace, ".agents/skills")), ["prompt-engineering"]);
      const saved = join(result.backup, "agents", agentId);
      assert.deepEqual(await readdir(join(saved, ".claude/skills")), ["token-optimizer"]);
      const savedLock = JSON.parse(await readFile(join(saved, ".marion/skills-lock.json"), "utf8"));
      assert.ok(REMOVED_SKILL && REMOVED_SKILL in savedLock.skills);
    }
    assert.equal(lines.filter((line) => line.startsWith("  done: ")).length, result.changes.length);
    return { changes: String(result.changes.length), backup: "complete" };
  });

  await step("a second run finds nothing to change", async () => {
    const teamNow = await readFile(join(userData, TEAM_FILE), "utf8");
    const result = await cleanUniversalTeam(options);
    assert.equal(result.changes.length, 0);
    assert.equal(result.backup, null);
    assert.equal(await readFile(join(userData, TEAM_FILE), "utf8"), teamNow);
    assert.equal((await readdir(backupRoot)).length, 1);
    return { changes: "0" };
  });
} finally {
  await rm(root, { recursive: true, force: true });
}

await mkdir(".marion-build", { recursive: true });
await writeFile(".marion-build/clean-universal-team-e2e.json", `${JSON.stringify(report, null, 2)}\n`);
for (const entry of report)
  process.stdout.write(`${entry.passed ? "PASS" : "FAIL"} ${entry.name}${entry.error ? `: ${entry.error}` : ""}\n`);
if (report.length < 4 || report.some((entry) => !entry.passed)) process.exitCode = 1;
