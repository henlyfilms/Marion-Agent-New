import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join, relative } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import type { PathChange, RowCounts } from "../../backend/agent-move/agent-rows";
import { writeJsonFileAtomically } from "../../backend/atomic-json-file";
import { databaseRows, requiredStringColumn } from "../../backend/database/database-rows";
import { runCauseEffect } from "../../backend/effect-boundary";
import { realFiles } from "../../backend/real-files";

const { createReadStream } = realFiles;
const { lstat, mkdir, readdir, readFile, readlink, rename, rm, stat } = realFiles.promises;

const run = promisify(execFile);

const HASHES_AT_ONCE = 8;

export const EMPTY_FOLDER = "directory";

export const ROWS_FILE = "rows.db";
export const MANIFEST_FILE = "manifest.json";
export const FILES_FOLDER = "files";

export interface BotHome {
  userData: string;
  marionRoot: string;
  claudeHomes: readonly string[];
  codexHomes: readonly string[];
}

export interface PackedFile {
  path: string;
  size: number;
  mode: number;
  digest: string;
}

export interface BotManifest {
  version: 1;
  moveId: string;
  agentId: string;
  name: string;
  schemaVersion: number;
  packedAt: string;
  fingerprint: string;
  userData: string;
  marionRoot: string;
  rows: RowCounts;
  files: PackedFile[];
}

function isPackedFile(value: unknown): value is PackedFile {
  return (
    isDynamicRecord(value) &&
    typeof value.path === "string" &&
    !value.path.startsWith("/") &&
    !value.path.split("/").includes("..") &&
    typeof value.size === "number" &&
    typeof value.mode === "number" &&
    typeof value.digest === "string"
  );
}

export async function readManifest(folder: string): Promise<BotManifest> {
  const value = JSON.parse(await readFile(join(folder, MANIFEST_FILE), "utf8"));
  if (
    !isDynamicRecord(value) ||
    value.version !== 1 ||
    typeof value.moveId !== "string" ||
    typeof value.agentId !== "string" ||
    typeof value.name !== "string" ||
    typeof value.schemaVersion !== "number" ||
    typeof value.packedAt !== "string" ||
    typeof value.fingerprint !== "string" ||
    typeof value.userData !== "string" ||
    typeof value.marionRoot !== "string" ||
    !isDynamicRecord(value.rows) ||
    !Array.isArray(value.files) ||
    !value.files.every(isPackedFile)
  )
    throw new Error("The copy of this bot is not complete.");
  const { moveId, agentId, name, schemaVersion, packedAt, fingerprint, userData, marionRoot, files } = value;
  const rows = Object.fromEntries(Object.entries(value.rows).map(([table, total]) => [table, Number(total)]));
  return {
    version: 1,
    moveId,
    agentId,
    name,
    schemaVersion,
    packedAt,
    fingerprint,
    userData,
    marionRoot,
    rows,
    files,
  };
}

export async function writeManifest(folder: string, manifest: BotManifest): Promise<void> {
  await runCauseEffect(writeJsonFileAtomically(join(folder, MANIFEST_FILE), manifest));
}

export async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

export async function copyTree(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  const flags = process.platform === "darwin" ? ["-cRp"] : ["-a", "--reflink=auto"];
  await run("/bin/cp", [...flags, from, to], { maxBuffer: 16 * 1024 * 1024 }).catch(async (error: unknown) => {
    const [original, copy] = await Promise.all([describeFiles(from), describeFiles(to)]);
    if (original.length === 0 || JSON.stringify(original) !== JSON.stringify(copy)) throw error;
  });
}

async function digestFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

async function describeFile(root: string, path: string): Promise<PackedFile | null> {
  const info = await lstat(path);
  const name = relative(root, path);
  if (info.isSymbolicLink()) return { path: name, size: 0, mode: 0, digest: `link:${await readlink(path)}` };
  if (info.isDirectory()) return { path: name, size: 0, mode: info.mode & 0o777, digest: EMPTY_FOLDER };
  if (!info.isFile()) return null;
  return { path: name, size: info.size, mode: info.mode & 0o777, digest: await digestFile(path) };
}

export async function describeFiles(root: string): Promise<PackedFile[]> {
  if (!(await exists(root))) return [];
  const names = await readdir(root, { recursive: true, withFileTypes: true });
  const filled = new Set(names.map((entry) => entry.parentPath));
  const paths = names
    .map((entry) => ({ path: join(entry.parentPath, entry.name), folder: entry.isDirectory() }))
    .filter(({ path, folder }) => !folder || !filled.has(path))
    .map(({ path }) => path);
  const files: PackedFile[] = [];
  for (let index = 0; index < paths.length; index += HASHES_AT_ONCE) {
    const batch = await Promise.all(paths.slice(index, index + HASHES_AT_ONCE).map((path) => describeFile(root, path)));
    files.push(...batch.filter((file) => file !== null));
  }
  return files.sort((left, right) => (left.path < right.path ? -1 : 1));
}

export async function filesDiffer(folder: string, manifest: BotManifest): Promise<string | null> {
  const present = new Map((await describeFiles(join(folder, FILES_FOLDER))).map((file) => [file.path, file]));
  for (const file of manifest.files) {
    const found = present.get(file.path);
    if (found?.digest !== file.digest || found.size !== file.size) return file.path;
    present.delete(file.path);
  }
  return present.keys().next().value ?? null;
}

function sessionDigest(id: string): string {
  return createHash("sha256").update(id).digest("hex");
}

interface PackedNames {
  messageIds: string[];
  generatedIds: string[];
  sessions: Array<{ id: string; externalId: string; provider: string }>;
}

function packedNames(packPath: string): PackedNames {
  const db = new DatabaseSync(packPath, { readOnly: true });
  try {
    const column = (sql: string, name: string) =>
      databaseRows(db.prepare(sql).all()).map((row) => requiredStringColumn(row, name));
    return {
      messageIds: column("SELECT message_id FROM projection_mailbox_messages", "message_id"),
      generatedIds: column(
        "SELECT attachment_id FROM projection_attachments WHERE owner_kind = 'generated'",
        "attachment_id",
      ),
      sessions: databaseRows(
        db.prepare("SELECT id, external_session_id, provider FROM projection_provider_sessions").all(),
      ).map((row) => ({
        id: requiredStringColumn(row, "id"),
        externalId: requiredStringColumn(row, "external_session_id"),
        provider: requiredStringColumn(row, "provider"),
      })),
    };
  } finally {
    db.close();
  }
}

export function claudeProjectFolder(workspace: string): string {
  return workspace.replace(/[^a-zA-Z0-9]/gu, "-");
}

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,200}$/u;

async function claudeTranscripts(homes: readonly string[], ids: ReadonlySet<string>): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const newest = new Map<string, number>();
  for (const home of homes) {
    const projects = join(home, "projects");
    const folders = await readdir(projects).catch(() => []);
    for (const folder of folders) {
      const names = await readdir(join(projects, folder)).catch(() => []);
      for (const name of names) {
        const id = name.replace(/\.jsonl$/u, "");
        if (!ids.has(id)) continue;
        const path = join(projects, folder, name);
        const { mtimeMs } = await stat(path);
        if (mtimeMs <= (newest.get(name) ?? 0)) continue;
        newest.set(name, mtimeMs);
        found.set(name, path);
      }
    }
  }
  return found;
}

async function codexTranscripts(homes: readonly string[], ids: readonly string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  if (ids.length === 0) return found;
  const newest = new Map<string, number>();
  for (const home of homes) {
    const root = join(home, "sessions");
    const entries = await readdir(root, { recursive: true, withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isFile() || !ids.some((id) => entry.name.endsWith(`-${id}.jsonl`))) continue;
      const path = join(entry.parentPath, entry.name);
      const name = relative(root, path);
      const { mtimeMs } = await stat(path);
      if (mtimeMs <= (newest.get(name) ?? 0)) continue;
      newest.set(name, mtimeMs);
      found.set(name, path);
    }
  }
  return found;
}

const SESSION_FOLDERS = ["provider-handoffs", "provider-toolsets", "provider-work-steps"] as const;

export async function packFiles(folder: string, agentId: string, home: BotHome): Promise<void> {
  const { messageIds, generatedIds, sessions } = packedNames(join(folder, ROWS_FILE));
  const files = join(folder, FILES_FOLDER);
  await mkdir(files, { recursive: true, mode: 0o700 });
  const transfers = join(home.marionRoot, "Shared", "Transfers");
  const copies: Array<[from: string, to: string]> = [
    [join(home.marionRoot, "Agents", agentId), "workspace"],
    [join(home.marionRoot, "Bots", agentId), "legacy"],
    [join(home.userData, "avatars", "agents", agentId), "avatar"],
    ...messageIds.map((id): [string, string] => [join(transfers, id), join("transfers", id)]),
    ...generatedIds.map((id): [string, string] => [join(transfers, "generated", id), join("generated", id)]),
    ...sessions.flatMap(
      ({ id, externalId }): Array<[string, string]> => [
        ...SESSION_FOLDERS.map((name): [string, string] => [
          join(home.userData, name, sessionDigest(externalId)),
          join("sessions", name, sessionDigest(externalId)),
        ]),
        [
          join(home.userData, "provider-work-steps", "v2", sessionDigest(id)),
          join("sessions", "provider-work-steps", "v2", sessionDigest(id)),
        ],
      ],
    ),
  ];
  const idsOf = (provider: string) =>
    sessions.filter((session) => session.provider === provider).map((session) => session.externalId);
  for (const [name, path] of await claudeTranscripts(home.claudeHomes, new Set(idsOf("claude"))))
    copies.push([path, join("claude", name)]);
  for (const [name, path] of await codexTranscripts(home.codexHomes, idsOf("codex")))
    copies.push([path, join("codex", name)]);
  for (const [from, to] of copies) if (await exists(from)) await copyTree(from, join(files, to));
}

async function place(from: string, to: string, replace: "keep" | "replace"): Promise<void> {
  if (replace === "keep" && (await exists(to))) return;
  const staged = `${to}.move-${randomUUID()}`;
  await copyTree(from, staged);
  await rm(to, { recursive: true, force: true });
  await rename(staged, to);
}

async function placeEach(from: string, to: string, replace: "keep" | "replace"): Promise<void> {
  for (const name of await readdir(from).catch(() => [])) {
    if (!SAFE_NAME.test(name)) throw new Error("The copy of this bot holds a file name that is not allowed.");
    await place(join(from, name), join(to, name), replace);
  }
}

export interface PlaceOptions {
  home: BotHome;
  claudeHome: string;
  codexHome: string;
  setAside: string;
}

export async function placeFiles(folder: string, agentId: string, options: PlaceOptions): Promise<void> {
  const { home, claudeHome, codexHome, setAside } = options;
  const files = join(folder, FILES_FOLDER);
  const workspace = join(home.marionRoot, "Agents", agentId);
  if ((await exists(workspace)) && (await readdir(workspace)).length > 0) {
    await mkdir(setAside, { recursive: true, mode: 0o700 });
    await rename(workspace, join(setAside, `${agentId}-${randomUUID()}`));
  }
  if (await exists(join(files, "workspace"))) await place(join(files, "workspace"), workspace, "replace");
  if (await exists(join(files, "legacy")))
    await place(join(files, "legacy"), join(home.marionRoot, "Bots", agentId), "keep");
  if (await exists(join(files, "avatar")))
    await place(join(files, "avatar"), join(home.userData, "avatars", "agents", agentId), "replace");
  const transfers = join(home.marionRoot, "Shared", "Transfers");
  await placeEach(join(files, "transfers"), transfers, "keep");
  await placeEach(join(files, "generated"), join(transfers, "generated"), "keep");
  for (const name of [...SESSION_FOLDERS, "provider-work-steps/v2"]) {
    const from = join(files, "sessions", name);
    for (const file of await readdir(from).catch(() => []))
      if (/^[a-f0-9]{64}$/u.test(file)) await place(join(from, file), join(home.userData, name, file), "replace");
  }
  await placeEach(join(files, "claude"), join(claudeHome, "projects", claudeProjectFolder(workspace)), "replace");
  const codex = join(files, "codex");
  for (const file of (await describeFiles(codex)).filter(({ digest }) => digest !== EMPTY_FOLDER))
    await place(join(codex, file.path), join(codexHome, "sessions", file.path), "replace");
}

export function movedPaths(manifest: BotManifest, home: BotHome): PathChange[] {
  return [
    { from: manifest.marionRoot, to: home.marionRoot },
    { from: manifest.userData, to: home.userData },
  ];
}
