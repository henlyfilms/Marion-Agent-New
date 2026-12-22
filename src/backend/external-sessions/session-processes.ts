import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { type AgentCliInfo, cliSpawnTarget } from "../cli";
import { fileStamp } from "./session-files";

export type SessionCli = Pick<AgentCliInfo, "executable" | "launchPath">;

export interface RunOptions {
  cli: SessionCli;
  argv: readonly string[];
  folder: string | null;
  signal: AbortSignal;
}

const PRIVATE_VARIABLES = /^(?:ELECTRON_|MARION_|CLAUDE_CODE_|CLAUDECODE$)/u;
const ERROR_BYTES = 4_000;
const LOG_LINE = /^(?:\S+Z?\s+)?(?:DEBUG|INFO|WARN|Warning:)/u;

function sessionEnvironment({ launchPath }: SessionCli): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(([name]) => !PRIVATE_VARIABLES.test(name));
  return { ...Object.fromEntries(inherited), ...(launchPath ? { PATH: launchPath } : {}) };
}

function lastErrorLine(errors: string): string | null {
  const lines = errors.split("\n").map((line) => line.trim());
  return lines.filter((line) => line.length > 0 && !LOG_LINE.test(line)).at(-1) ?? null;
}

export async function runCli({ cli, argv, folder, signal }: RunOptions): Promise<string> {
  const target = cliSpawnTarget(cli.executable, argv);
  const cwd = folder && (await fileStamp(folder)) ? folder : homedir();
  const child = spawn(target.command, target.args, { cwd, env: sessionEnvironment(cli), signal, stdio: "pipe" });
  let errors = "";
  let output = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    errors = (errors + chunk).slice(-ERROR_BYTES);
  });
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  child.stdin.on("error", () => undefined);
  child.stdin.end();
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(lastErrorLine(errors) ?? `Exit code ${code ?? "none"}`));
    });
  });
}
