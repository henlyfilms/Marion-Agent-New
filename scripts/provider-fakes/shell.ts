import { spawnSync } from "node:child_process";
import { logEntry } from "./acp-agent";

export function runFakeShell(command: string, cwd: string, launch: readonly string[] = ["/bin/sh", "-c"]): string {
  const [program = "/bin/sh", ...args] = launch;
  const result = spawnSync(program, [...args, command], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  logEntry({ event: "shell", text: command, status: result.status, output });
  return output;
}
