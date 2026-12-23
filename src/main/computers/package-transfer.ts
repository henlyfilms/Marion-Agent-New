import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { realFiles } from "../../backend/real-files";
import { removeTree } from "../../backend/remove-tree";
import {
  copyTree,
  EMPTY_FOLDER,
  exists,
  FILES_FOLDER,
  MANIFEST_FILE,
  type PackedFile,
  ROWS_FILE,
  readManifest,
} from "./bot-package";
import { MOVES_FOLDER } from "./move-station";
import { REMOTE_HOME } from "./remote-script";
import { runSsh, SSH, shellCommand, sshArguments } from "./ssh";

const { mkdir, rename } = realFiles.promises;

const REMOTE_MOVES = `$HOME/${REMOTE_HOME}/userdata/${MOVES_FOLDER}`;
const TRANSFER_TIMEOUT_MS = 6 * 60 * 60_000;

function ended(child: ReturnType<typeof spawn>, what: string): Promise<void> {
  let problem = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    problem = `${problem}${chunk.toString("utf8")}`.slice(-2_000);
  });
  return new Promise((resolveEnd, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolveEnd();
      else reject(new Error(`${what} stopped (${code ?? "signal"}). ${problem.trim()}`));
    });
  });
}

export async function sendPackage(host: string, folder: string, agentId: string): Promise<void> {
  const target = `${REMOTE_MOVES}/incoming/${agentId}`;
  const script = `set -eu
umask 077
TARGET="${target}"
drop() {
  if rm -rf "$1" 2>/dev/null; then return 0; fi
  chmod -R u+rwX "$1"
  rm -rf "$1"
}
drop "$TARGET.partial"
mkdir -p "$TARGET.partial"
tar -xzpf - -C "$TARGET.partial"
drop "$TARGET"
mv "$TARGET.partial" "$TARGET"`;
  const tar = spawn("/usr/bin/tar", ["--no-xattrs", "-czf", "-", "-C", folder, "."], {
    env: { ...process.env, COPYFILE_DISABLE: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const packed = ended(tar, "Packing the bot");
  try {
    await Promise.all([
      runSsh(host, shellCommand(script), { input: tar.stdout, timeoutMs: TRANSFER_TIMEOUT_MS }),
      packed,
    ]);
  } finally {
    tar.kill();
  }
}

async function fetchFiles(host: string, source: string, names: readonly string[], target: string): Promise<void> {
  const command = shellCommand(`cd "${source}" && tar --null --no-recursion -czf - -T -`);
  const ssh = spawn(SSH, sshArguments(host, command), { stdio: ["pipe", "pipe", "pipe"] });
  const tar = spawn("/usr/bin/tar", ["-xzpf", "-", "-C", target], { stdio: ["pipe", "ignore", "pipe"] });
  const deadline = setTimeout(() => ssh.kill(), TRANSFER_TIMEOUT_MS);
  const read = ended(ssh, "Reading the bot");
  const unpacked = ended(tar, "Unpacking the bot");
  try {
    ssh.stdin.on("error", () => undefined);
    ssh.stdin.end(names.map((name) => `${name}\0`).join(""));
    await Promise.all([read, unpacked, pipeline(ssh.stdout, tar.stdin)]);
  } finally {
    clearTimeout(deadline);
    ssh.kill();
    tar.kill();
  }
}

export interface FetchOptions {
  host: string;
  agentId: string;
  target: string;
  previous: string | null;
}

export async function fetchPackage({ host, agentId, target, previous }: FetchOptions): Promise<void> {
  const source = `${REMOTE_MOVES}/outgoing/${agentId}`;
  const staged = `${target}.${randomUUID()}.partial`;
  await mkdir(staged, { recursive: true, mode: 0o700 });
  try {
    await fetchFiles(host, source, [MANIFEST_FILE], staged);
    const { files } = await readManifest(staged);
    const known = previous === null ? new Map<string, string>() : await knownFiles(previous);
    const wanted = [ROWS_FILE];
    for (const file of files) {
      const path = join(FILES_FOLDER, file.path);
      const same = previous !== null && known.get(file.path) === fileMark(file);
      if (file.digest === EMPTY_FOLDER) await mkdir(join(staged, path), { recursive: true, mode: file.mode });
      else if (same && (await exists(join(previous, path)))) await copyTree(join(previous, path), join(staged, path));
      else wanted.push(path);
    }
    await fetchFiles(host, source, wanted, staged);
    await mkdir(join(staged, FILES_FOLDER), { recursive: true, mode: 0o700 });
    await removeTree(target);
    await rename(staged, target);
  } finally {
    await removeTree(staged);
  }
}

function fileMark({ digest, mode }: PackedFile): string {
  return `${digest}:${mode}`;
}

async function knownFiles(folder: string): Promise<Map<string, string>> {
  const manifest = await readManifest(folder).catch(() => null);
  return new Map(manifest?.files.map((file) => [file.path, fileMark(file)]) ?? []);
}
