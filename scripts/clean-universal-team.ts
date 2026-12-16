import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { cp, lstat, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { redactText } from "@marion/logging";
import { singleInstanceOwnerPid } from "../src/main/single-instance-owner";
import { readScriptArguments } from "./script-arguments";

export const REMOVED_SKILL_IDS = [
  "local-skill-9abc156c-2dc8-4347-81b6-eac86d23b1b6",
  "local-skill-81f940d6-37d2-4e6d-b74b-30f724345688",
  "local-skill-7c8b685f-2818-402a-8723-eac6a19d71d8",
] as const;
export const UNPINNED_SKILL_IDS = ["local-skill-d06822c9-ad80-4109-9958-2d36e7fc9210"] as const;
export const REMOVED_MEMORY_IDS = ["umem-648143ae-2fb0-4f67-b579-4e689b3a50a4"] as const;
const REMOVED_BUILDER_SKILLS = ["builder-token-optimizer"] as const;

const TEAM_FILE = "marion-universal-team-v1.json";
const DATABASE_FILE = "marion.db";
const LOCAL_SKILLS_FOLDER = "local-skills";
const SKILL_FOLDER_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const INSTALL_FOLDERS = [".agents/skills", ".claude/skills", ".marion/skills-disabled"] as const;

const USAGE = `Usage: bun scripts/clean-universal-team.ts --user-data <folder> --builder-skills <folder> [--backup-root <folder>] [--dry-run]

Removes the universal skills and the universal memory that conflict with the bot settings,
unpins the Prompt engineering skill, and removes the builder-token-optimizer Builder skill.
It makes a timestamped backup first. The app must not run on the data.

  --user-data       The Marion Agent data folder.
  --builder-skills  The Builder Skills folder.
  --backup-root     Where the backup goes. Default: <parent of Builder Skills>/Backups/universal-team-cleanup.
  --dry-run         Print the changes and change nothing.`;

type Change =
  | { readonly kind: "teamSkill"; readonly skillId: string; readonly action: "remove" | "unpin" }
  | { readonly kind: "teamMemory"; readonly memoryId: string; readonly text: string }
  | { readonly kind: "librarySkill"; readonly skillId: string; readonly path: string }
  | {
      readonly kind: "agentSkill";
      readonly agentId: string;
      readonly agentName: string;
      readonly workspace: string;
      readonly skillId: string;
      readonly folders: readonly string[];
    }
  | { readonly kind: "builderSkill"; readonly path: string };

interface TeamFile {
  readonly record: DynamicRecord;
  readonly memories: readonly DynamicRecord[];
  readonly skillIds: readonly string[];
}

interface Agent {
  readonly id: string;
  readonly name: string;
  readonly workspace: string;
}

export interface CleanupOptions {
  readonly userData: string;
  readonly builderSkills: string;
  readonly backupRoot: string;
  readonly dryRun: boolean;
  readonly now?: Date;
  readonly print?: (line: string) => void;
}

export interface CleanupResult {
  readonly changes: readonly Change[];
  readonly backup: string | null;
}

export class CleanupRefused extends Error {}

function describeChange(change: Change): string {
  switch (change.kind) {
    case "teamSkill":
      return change.action === "remove"
        ? `Remove universal skill ${change.skillId} from the team.`
        : `Unpin universal skill ${change.skillId}. It stays in the local skill library.`;
    case "teamMemory":
      return `Remove universal memory ${change.memoryId}: "${redactText(change.text)}"`;
    case "librarySkill":
      return `Remove local library skill ${change.skillId} (${change.path}).`;
    case "agentSkill":
      return `Uninstall skill ${change.skillId} from bot ${change.agentName} (${change.workspace}): ${change.folders.join(", ")}.`;
    case "builderSkill":
      return `Remove Builder skill ${change.path}.`;
  }
}

function appOwnerPid(userData: string): number | null {
  const pid = singleInstanceOwnerPid(userData);
  if (pid === null) return null;
  try {
    process.kill(pid, 0);
    return pid;
  } catch (error) {
    if (isDynamicRecord(error) && error.code === "EPERM") return pid;
    return null;
  }
}

function parseRecord(text: string): DynamicRecord | null {
  const value = JSON.parse(text);
  return isDynamicRecord(value) ? value : null;
}

function decodeTeamFile(text: string): TeamFile {
  const parsed = parseRecord(text);
  if (parsed?.version !== 1 || !Array.isArray(parsed.memories) || !Array.isArray(parsed.skillIds))
    throw new CleanupRefused(`${TEAM_FILE} has a format that this script does not know.`);
  return {
    record: parsed,
    memories: parsed.memories.filter(isDynamicRecord),
    skillIds: parsed.skillIds.filter(isString),
  };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isDynamicRecord(error) && error.code === "ENOENT") return false;
    throw error;
  }
}

function readAgents(userData: string): Agent[] {
  const path = join(userData, DATABASE_FILE);
  if (!existsSync(path)) return [];
  const database = new Database(path, { readwrite: true, create: false });
  database.run("PRAGMA query_only = ON");
  try {
    const rows = database
      .query<{ agent_id: string; agent_json: string }, []>("SELECT agent_id, agent_json FROM projection_agents")
      .all();
    return rows.flatMap((row) => {
      const agent = parseRecord(row.agent_json);
      if (!agent || !isString(agent.workspacePath)) return [];
      return [
        { id: row.agent_id, name: isString(agent.name) ? agent.name : row.agent_id, workspace: agent.workspacePath },
      ];
    });
  } finally {
    database.close();
  }
}

function lockPath(workspace: string): string {
  return join(workspace, ".marion", "skills-lock.json");
}

async function readLock(workspace: string): Promise<DynamicRecord | null> {
  const path = lockPath(workspace);
  if (!(await pathExists(path))) return null;
  const parsed = parseRecord(await readFile(path, "utf8"));
  if (parsed?.version !== 1 || !isDynamicRecord(parsed.skills))
    throw new CleanupRefused(`The skill lock of ${workspace} has a format that this script does not know.`);
  return parsed;
}

function entryFolders(entry: unknown, workspace: string, skillId: string): string[] {
  if (!isDynamicRecord(entry) || !isString(entry.slug))
    throw new CleanupRefused(`The lock entry ${skillId} in ${workspace} has no folder name.`);
  const extra = Array.isArray(entry.folders) ? entry.folders.filter(isString) : [];
  const folders = [entry.slug, ...extra];
  for (const folder of folders)
    if (!SKILL_FOLDER_PATTERN.test(folder))
      throw new CleanupRefused(`The lock entry ${skillId} in ${workspace} has an unsafe folder name: ${folder}`);
  return folders;
}

async function planChanges(options: CleanupOptions, team: TeamFile): Promise<Change[]> {
  const changes: Change[] = [];
  for (const skillId of REMOVED_SKILL_IDS)
    if (team.skillIds.includes(skillId)) changes.push({ kind: "teamSkill", skillId, action: "remove" });
  for (const skillId of UNPINNED_SKILL_IDS)
    if (team.skillIds.includes(skillId)) changes.push({ kind: "teamSkill", skillId, action: "unpin" });
  for (const memoryId of REMOVED_MEMORY_IDS) {
    const memory = team.memories.find((entry) => entry.id === memoryId);
    if (memory) changes.push({ kind: "teamMemory", memoryId, text: isString(memory.text) ? memory.text : "" });
  }
  for (const skillId of REMOVED_SKILL_IDS) {
    const path = join(options.userData, LOCAL_SKILLS_FOLDER, skillId);
    if (await pathExists(path)) changes.push({ kind: "librarySkill", skillId, path });
  }
  for (const agent of readAgents(options.userData)) {
    if (!(await pathExists(agent.workspace))) continue;
    const lock = await readLock(agent.workspace);
    if (!lock || !isDynamicRecord(lock.skills)) continue;
    for (const skillId of REMOVED_SKILL_IDS) {
      const entry = lock.skills[skillId];
      if (entry === undefined) continue;
      changes.push({
        kind: "agentSkill",
        agentId: agent.id,
        agentName: agent.name,
        workspace: agent.workspace,
        skillId,
        folders: entryFolders(entry, agent.workspace, skillId),
      });
    }
  }
  for (const name of REMOVED_BUILDER_SKILLS) {
    const path = join(options.builderSkills, name);
    if (await pathExists(path)) changes.push({ kind: "builderSkill", path });
  }
  return changes;
}

function timestamp(now: Date): string {
  return now
    .toISOString()
    .replaceAll(":", "-")
    .replace(/\.\d{3}Z$/u, "Z");
}

async function copyInto(source: string, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  await cp(source, target, { recursive: true, errorOnExist: true, force: false, verbatimSymlinks: true });
}

async function backUp(options: CleanupOptions, changes: readonly Change[]): Promise<string> {
  const folder = join(options.backupRoot, timestamp(options.now ?? new Date()));
  if (await pathExists(folder)) throw new CleanupRefused(`The backup folder already exists: ${folder}`);
  await mkdir(folder, { recursive: true });
  await copyInto(join(options.userData, TEAM_FILE), join(folder, "user-data", TEAM_FILE));
  for (const change of changes) {
    if (change.kind === "librarySkill")
      await copyInto(change.path, join(folder, "user-data", LOCAL_SKILLS_FOLDER, change.skillId));
    if (change.kind === "builderSkill")
      await copyInto(change.path, join(folder, "builder-skills", basename(change.path)));
    if (change.kind === "agentSkill") {
      const target = join(folder, "agents", change.agentId);
      const lockCopy = join(target, ".marion", "skills-lock.json");
      if (!(await pathExists(lockCopy))) await copyInto(lockPath(change.workspace), lockCopy);
      for (const installFolder of INSTALL_FOLDERS)
        for (const name of change.folders) {
          const source = join(change.workspace, installFolder, name);
          if (await pathExists(source)) await copyInto(source, join(target, installFolder, name));
        }
    }
  }
  const manifest = {
    createdAt: (options.now ?? new Date()).toISOString(),
    userData: options.userData,
    builderSkills: options.builderSkills,
    changes,
  };
  await writeFile(join(folder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { flag: "wx" });
  return folder;
}

async function writeAtomically(path: string, text: string): Promise<void> {
  const temporary = `${path}.${process.pid}.${crypto.randomUUID()}.tmp`;
  await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
}

async function applyTeamChanges(userData: string, team: TeamFile, changes: readonly Change[]): Promise<void> {
  const skillIds = new Set(changes.flatMap((change) => (change.kind === "teamSkill" ? [change.skillId] : [])));
  const memoryIds = new Set(changes.flatMap((change) => (change.kind === "teamMemory" ? [change.memoryId] : [])));
  if (skillIds.size === 0 && memoryIds.size === 0) return;
  const next = {
    ...team.record,
    skillIds: team.skillIds.filter((id) => !skillIds.has(id)),
    memories: team.memories.filter((memory) => !(isString(memory.id) && memoryIds.has(memory.id))),
  };
  await writeAtomically(join(userData, TEAM_FILE), `${JSON.stringify(next)}\n`);
}

async function applyAgentChange(change: Extract<Change, { kind: "agentSkill" }>): Promise<void> {
  for (const installFolder of INSTALL_FOLDERS)
    for (const name of change.folders)
      await rm(join(change.workspace, installFolder, name), { recursive: true, force: true });
  const lock = await readLock(change.workspace);
  if (!lock || !isDynamicRecord(lock.skills)) return;
  const skills = Object.fromEntries(Object.entries(lock.skills).filter(([skillId]) => skillId !== change.skillId));
  await writeAtomically(lockPath(change.workspace), `${JSON.stringify({ ...lock, skills }, null, 2)}\n`);
}

export async function cleanUniversalTeam(options: CleanupOptions): Promise<CleanupResult> {
  const print = options.print ?? ((line: string) => process.stdout.write(`${line}\n`));
  const pid = appOwnerPid(options.userData);
  if (pid !== null)
    throw new CleanupRefused(`Marion Agent runs on this data (process ${pid}). Quit the app, then run this again.`);
  const teamPath = join(options.userData, TEAM_FILE);
  if (!(await pathExists(teamPath))) throw new CleanupRefused(`${teamPath} does not exist.`);
  const team = decodeTeamFile(await readFile(teamPath, "utf8"));
  const changes = await planChanges(options, team);
  if (changes.length === 0) {
    print("Nothing to change. The cleanup is already done.");
    return { changes, backup: null };
  }
  if (options.dryRun) {
    print(`Dry run. ${changes.length} changes. Nothing was changed.`);
    for (const change of changes) print(`  would: ${describeChange(change)}`);
    return { changes, backup: null };
  }
  const backup = await backUp(options, changes);
  print(`Backup: ${backup}`);
  await applyTeamChanges(options.userData, team, changes);
  for (const change of changes) {
    if (change.kind === "librarySkill") await rm(change.path, { recursive: true, force: true });
    if (change.kind === "builderSkill") await rm(change.path, { recursive: true, force: true });
    if (change.kind === "agentSkill") await applyAgentChange(change);
    print(`  done: ${describeChange(change)}`);
  }
  print(`${changes.length} changes done.`);
  return { changes, backup };
}

if (import.meta.main) {
  const parsed = readScriptArguments({
    usage: USAGE,
    options: {
      "user-data": { type: "string" },
      "builder-skills": { type: "string" },
      "backup-root": { type: "string" },
      "dry-run": { type: "boolean" },
    },
  });
  if (parsed) {
    const userData = parsed.values["user-data"];
    const builderSkills = parsed.values["builder-skills"];
    if (!userData || !builderSkills) {
      process.stderr.write(`${USAGE}\n`);
      process.exit(2);
    }
    const builderSkillsPath = resolve(builderSkills);
    try {
      await cleanUniversalTeam({
        userData: resolve(userData),
        builderSkills: builderSkillsPath,
        backupRoot: resolve(
          parsed.values["backup-root"] ?? join(dirname(builderSkillsPath), "Backups", "universal-team-cleanup"),
        ),
        dryRun: parsed.values["dry-run"] === true,
      });
    } catch (error) {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
  }
}
