import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const PROGRAMS = "/^(codex|language_server|agy|antigravity)/i";

export type OpenFiles = ReadonlyMap<string, ReadonlySet<string>>;

export async function openSessionFiles(): Promise<OpenFiles | null> {
  if (process.platform === "win32") return null;
  const open = new Map<string, Set<string>>();
  const { stdout } = await run("lsof", ["-n", "-P", "-w", "-Fcn", "-c", PROGRAMS], {
    maxBuffer: 32 * 1024 * 1024,
    timeout: 5_000,
  }).catch((error: { stdout?: string; code?: number | string }) => {
    if (error.code !== 1) throw error;
    return { stdout: error.stdout ?? "" };
  });
  let program = "";
  for (const line of stdout.split("\n")) {
    if (line.startsWith("c")) program = line.slice(1);
    if (!line.startsWith("n/")) continue;
    const path = line.slice(1);
    open.set(path, (open.get(path) ?? new Set()).add(program));
  }
  return open;
}
