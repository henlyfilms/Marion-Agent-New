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
import { removeTree } from "../../backend/remove-tree";

const { createReadStream } = realFiles;
const { lstat, mkdir, open, readdir, readFile, readlink, rename, stat } = realFiles.promises;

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
  hop: number;
  rowsDigest: string;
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
    typeof value.hop !== "number" ||
    typeof value.rowsDigest !== "string" ||
    typeof value.packedAt !== "string" ||
    typeof value.fingerprint !== "string" ||
    typeof value.userData !== "string" ||
    typeof value.marionRoot !== "string" ||
    !isDynamicRecord(value.rows) ||
    !Array.isArray(value.files) ||
    !value.files.every(isPackedFile)
  )
    throw new Error("The copy of this bot is not complete.");
  const { moveId, agentId, name, schemaVersion, hop, rowsDigest, packedAt, fingerprint, userData, marionRoot, files } =
    value;
  const rows = Object.fromEntries(Object.entries(value.rows).map(([table, total]) => [table, Number(total)]));
  return {
    version: 1,
    moveId,
    agentId,
    name,
    schemaVersion,
    hop,
    rowsDigest,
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

export async function digestFile(path: string): Promise<string> {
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

const WORKSPACE = "workspace";

const SESSION_FOLDERS = ["provider-handoffs", "provider-toolsets", "provider-work-steps"] as const;

export interface LiveFiles {
  from: string;
  to: string;
}

export async function liveFiles(rows: string, agentId: string, home: BotHome): Promise<LiveFiles[]> {
  const { messageIds, generatedIds, sessions } = packedNames(rows);
  const transfers = join(home.marionRoot, "Shared", "Transfers");
  const copies: LiveFiles[] = [
    { from: join(home.marionRoot, "Agents", agentId), to: WORKSPACE },
    { from: join(home.marionRoot, "Bots", agentId), to: "legacy" },
    { from: join(home.userData, "avatars", "agents", agentId), to: "avatar" },
    ...messageIds.map((id) => ({ from: join(transfers, id), to: join("transfers", id) })),
    ...generatedIds.map((id) => ({ from: join(transfers, "generated", id), to: join("generated", id) })),
    ...sessions.flatMap(({ id, externalId }) => [
      ...SESSION_FOLDERS.map((name) => ({
        from: join(home.userData, name, sessionDigest(externalId)),
        to: join("sessions", name, sessionDigest(externalId)),
      })),
      {
        from: join(home.userData, "provider-work-steps", "v2", sessionDigest(id)),
        to: join("sessions", "provider-work-steps", "v2", sessionDigest(id)),
      },
    ]),
  ];
  const idsOf = (provider: string) =>
    sessions.filter((session) => session.provider === provider).map((session) => session.externalId);
  for (const [name, from] of await claudeTranscripts(home.claudeHomes, new Set(idsOf("claude"))))
    copies.push({ from, to: join("claude", name) });
  for (const [name, from] of await codexTranscripts(home.codexHomes, idsOf("codex")))
    copies.push({ from, to: join("codex", name) });
  const present: LiveFiles[] = [];
  for (const copy of copies) if (await exists(copy.from)) present.push(copy);
  return present;
}

export async function packFiles(folder: string, live: readonly LiveFiles[]): Promise<void> {
  const files = join(folder, FILES_FOLDER);
  await mkdir(files, { recursive: true, mode: 0o700 });
  for (const { from, to } of live) await copyTree(from, join(files, to));
}

interface FileMark {
  path: string;
  mark: string;
  size: number;
}

export async function fileMarks(root: string): Promise<FileMark[]> {
  const info = await lstat(root).catch(() => null);
  if (info === null) return [];
  const entries = info.isDirectory() ? await readdir(root, { recursive: true, withFileTypes: true }) : [];
  const paths = info.isDirectory() ? entries.map((entry) => join(entry.parentPath, entry.name)) : [root];
  const found: FileMark[] = [];
  for (const path of paths) {
    const entry = await lstat(path).catch(() => null);
    if (entry === null) continue;
    const name = relative(root, path);
    if (entry.isDirectory()) found.push({ path: name, mark: "folder", size: 0 });
    else if (entry.isSymbolicLink()) found.push({ path: name, mark: await readlink(path).catch(() => ""), size: 0 });
    else if (entry.isFile()) found.push({ path: name, mark: `${entry.size}:${entry.mtimeMs}`, size: entry.size });
  }
  return found;
}

export async function sizeOf(live: readonly LiveFiles[]): Promise<number> {
  let total = 0;
  for (const { from } of live) for (const { size } of await fileMarks(from)) total += size;
  return total;
}

export async function changedSince(folder: string, live: readonly LiveFiles[]): Promise<string | null> {
  for (const { from, to } of live) {
    const packed = join(folder, FILES_FOLDER, to);
    const copied = new Map((await fileMarks(packed)).map((file) => [file.path, file.mark]));
    for (const { path, mark } of await fileMarks(from)) {
      const known = copied.get(path);
      if (known !== mark && !(await sameContent(join(from, path), join(packed, path)))) return join(to, path);
      copied.delete(path);
    }
    const [missing] = copied.keys();
    if (missing !== undefined) return join(to, missing);
  }
  return null;
}

async function sameContent(left: string, right: string): Promise<boolean> {
  const [one, other] = await Promise.all([left, right].map((path) => lstat(path).catch(() => null)));
  if (!one?.isFile() || !other?.isFile() || one.size !== other.size) return false;
  const [first, second] = await Promise.all([digestFile(left), digestFile(right)]);
  return first === second;
}

const FLUSHED_AT_ONCE = 32;

export async function flushFolder(path: string): Promise<void> {
  const handle = await open(path, "r").catch(() => null);
  if (handle === null) return;
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function flushTree(root: string): Promise<void> {
  const info = await lstat(root).catch(() => null);
  if (info === null) return;
  const paths = [root, dirname(root)];
  if (info.isDirectory())
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true }))
      if (entry.isFile() || entry.isDirectory()) paths.push(join(entry.parentPath, entry.name));
  for (let index = 0; index < paths.length; index += FLUSHED_AT_ONCE)
    await Promise.all(paths.slice(index, index + FLUSHED_AT_ONCE).map(flushFolder));
}

async function place(from: string, to: string, replace: "keep" | "replace"): Promise<void> {
  if (replace === "keep" && (await exists(to))) return;
  const staged = `${to}.move-${randomUUID()}`;
  await copyTree(from, staged);
  await flushTree(staged);
  await removeTree(to);
  await rename(staged, to);
  await flushFolder(dirname(to));
}

async function placeEach(from: string, to: string, replace: "keep" | "replace"): Promise<void> {
  for (const name of await readdir(from).catch(() => [])) {
    if (!SAFE_NAME.test(name)) throw new Error("The copy of this bot holds a file name that is not allowed.");
    await place(join(from, name), join(to, name), replace);
  }
}

export async function putWorkspaceAside(agentId: string, home: BotHome, setAside: string): Promise<void> {
  const workspace = join(home.marionRoot, "Agents", agentId);
  if (!(await exists(workspace)) || (await readdir(workspace)).length === 0) return;
  await mkdir(setAside, { recursive: true, mode: 0o700 });
  await rename(workspace, join(setAside, `${agentId}-${randomUUID()}`));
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
  const placed =
    (await exists(join(files, WORKSPACE))) &&
    (await exists(workspace)) &&
    (await changedSince(folder, [{ from: workspace, to: WORKSPACE }])) === null;
  if (!placed) {
    await putWorkspaceAside(agentId, home, setAside);
    if (await exists(join(files, WORKSPACE))) await place(join(files, WORKSPACE), workspace, "replace");
  }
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
