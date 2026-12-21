import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { createInterface } from "node:readline";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { type AgentCliInfo, cliSpawnTarget } from "../cli";
import { fileStamp, jsonRecord } from "./session-files";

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

async function start({ cli, argv, folder, signal }: RunOptions) {
  const target = cliSpawnTarget(cli.executable, argv);
  const cwd = folder && (await fileStamp(folder)) ? folder : homedir();
  const child = spawn(target.command, target.args, { cwd, env: sessionEnvironment(cli), signal, stdio: "pipe" });
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    errors = (errors + chunk).slice(-ERROR_BYTES);
  });
  child.stdin.on("error", () => undefined);
  const lastError = () =>
    errors
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !LOG_LINE.test(line))
      .at(-1) ?? null;
  return { child, lastError };
}

export async function runCli(options: RunOptions & { input?: string }): Promise<string> {
  const { child, lastError } = await start(options);
  child.stdin.end(options.input ?? "");
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(output);
      else reject(new Error(lastError() ?? `Exit code ${code ?? "none"}`));
    });
  });
}

export interface RpcHandlers {
  onRequest: (method: string, params: DynamicRecord) => DynamicRecord | null;
  onNotification?: (method: string, params: DynamicRecord) => void;
}

export interface RpcConnection {
  call: (method: string, params: DynamicRecord) => Promise<DynamicRecord>;
  notify: (method: string, params: DynamicRecord) => void;
  closed: Promise<never>;
  close: () => void;
}

export async function openRpc(options: RunOptions, handlers: RpcHandlers): Promise<RpcConnection> {
  const { child, lastError } = await start(options);
  const waiting = new Map<number, { resolve: (value: DynamicRecord) => void; reject: (error: Error) => void }>();
  let lastId = 0;
  const write = (value: DynamicRecord) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...value })}\n`);
  createInterface({ input: child.stdout }).on("line", (line) => {
    const record = jsonRecord(line);
    if (!record) return;
    const params = isDynamicRecord(record.params) ? record.params : {};
    if (isString(record.method)) {
      if (record.id === undefined) return handlers.onNotification?.(record.method, params);
      const result = handlers.onRequest(record.method, params);
      write(result ? { id: record.id, result } : { id: record.id, error: { code: -32601, message: "Not supported" } });
      return;
    }
    const call = waiting.get(Number(record.id));
    if (!call) return;
    waiting.delete(Number(record.id));
    if (isDynamicRecord(record.error)) call.reject(new Error(String(record.error.message)));
    else call.resolve(isDynamicRecord(record.result) ? record.result : {});
  });
  const closed = new Promise<never>((_resolve, reject) => {
    const end = (error: Error) => {
      for (const { reject: fail } of waiting.values()) fail(error);
      waiting.clear();
      reject(error);
    };
    child.once("error", end);
    child.once("close", (code) => end(new Error(lastError() ?? `Exit code ${code ?? "none"}`)));
  });
  closed.catch(() => undefined);
  return {
    call: (method, params) =>
      new Promise((resolve, reject) => {
        const id = ++lastId;
        waiting.set(id, { resolve, reject });
        write({ id, method, params });
      }),
    notify: (method, params) => {
      write({ method, params });
    },
    closed,
    close: () => {
      child.stdin.end();
      child.kill();
    },
  };
}
