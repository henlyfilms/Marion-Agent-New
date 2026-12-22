import { type ChildProcess, spawn } from "node:child_process";
import { endProcessGroup } from "../process-group";

const COMMAND_TIMEOUT_MS = 60_000;
const COMMAND_OUTPUT_LIMIT = 4 * 1024 * 1024;

export interface BillingCommand {
  command: string;
  args: readonly string[];
  cwd: string;
  env: Readonly<Record<string, string>>;
  running: Set<ChildProcess>;
  timeoutMs?: number;
}

export function runBillingCommand(options: BillingCommand): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: { ...options.env },
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let stopped: string | null = null;
    options.running.add(child);
    const stop = (reason: string) => {
      stopped ??= reason;
      endProcessGroup(child, 0);
    };
    const limit = setTimeout(() => stop("a timeout"), options.timeoutMs ?? COMMAND_TIMEOUT_MS);
    const done = (failure: string | null) => {
      clearTimeout(limit);
      options.running.delete(child);
      if (failure === null) resolve(Buffer.concat(chunks).toString("utf8"));
      else reject(new Error(`A billing command ended with ${failure}.`));
    };
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > COMMAND_OUTPUT_LIMIT) stop("too much output");
      else chunks.push(chunk);
    });
    child.once("error", (error) => done("code" in error ? String(error.code) : "an error"));
    child.once("close", (code, signal) => done(stopped ?? (code === 0 ? null : String(code ?? signal))));
  });
}
