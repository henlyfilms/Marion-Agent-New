import { type ChildProcess, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";

export const SSH = "/usr/bin/ssh";
const HOST_PATTERN = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/u;
const OUTPUT_LIMIT = 4 * 1024 * 1024;
const ERROR_LIMIT = 4_000;
const TUNNEL_START_MS = 20_000;
const TUNNEL_PROBE_MS = 100;

const COMMON_OPTIONS = [
  "BatchMode=yes",
  "ConnectTimeout=10",
  "ServerAliveInterval=15",
  "ServerAliveCountMax=3",
  "RemoteCommand=none",
  "RequestTTY=no",
  "ForwardAgent=no",
  "ForwardX11=no",
].flatMap((option) => ["-o", option]);

export class SshFailure extends Error {
  override readonly name = "SshFailure";
  readonly code: number | null;

  constructor(message: string, code: number | null) {
    super(message);
    this.code = code;
  }
}

export function isSshHost(value: string): boolean {
  return HOST_PATTERN.test(value);
}

function requireHost(host: string): string {
  if (!isSshHost(host)) throw new SshFailure("The name of the computer is not valid.", null);
  return host;
}

export async function knownSshHosts(path = join(homedir(), ".ssh", "config")): Promise<string[]> {
  const text = await readFile(path, "utf8").catch(() => "");
  const hosts = text.split("\n").flatMap((line) => {
    const names = /^\s*host(?:\s+|\s*=\s*)(.+)$/iu.exec(line)?.[1];
    return names === undefined ? [] : names.replaceAll('"', "").trim().split(/\s+/u);
  });
  return [...new Set(hosts)].filter((host) => isSshHost(host) && host !== "github.com" && host !== "gitlab.com");
}

export function shellCommand(script: string): string {
  return `sh -c '${script.replaceAll("'", `'"'"'`)}'`;
}

export function sshArguments(host: string, command: string): string[] {
  return [...COMMON_OPTIONS, "--", requireHost(host), command];
}

export interface SshRunOptions {
  timeoutMs: number;
  input?: Readable | string;
  signal?: AbortSignal;
  onOutput?: (text: string) => void;
}

export function runSsh(host: string, command: string, options: SshRunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(SSH, sshArguments(host, command), {
      stdio: ["pipe", "pipe", "pipe"],
      ...(options.signal ? { signal: options.signal } : {}),
    });
    let output = "";
    let problem = "";
    let expired = false;
    const deadline = setTimeout(() => {
      expired = true;
      child.kill("SIGTERM");
    }, options.timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      options.onOutput?.(text);
      if (output.length < OUTPUT_LIMIT) output += text;
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      problem = (problem + text).slice(-ERROR_LIMIT);
    });
    child.on("error", (error) => {
      clearTimeout(deadline);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(deadline);
      if (code === 0) resolve(output);
      else if (expired) reject(new SshFailure("The other computer did not answer in time.", null));
      else reject(new SshFailure(problem.trim() || `SSH stopped with code ${code ?? "unknown"}.`, code));
    });
    child.stdin.on("error", () => undefined);
    if (options.input === undefined) child.stdin.end();
    else if (typeof options.input === "string") child.stdin.end(options.input);
    else options.input.on("error", (error) => child.stdin.destroy(error)).pipe(child.stdin);
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => {
        if (address !== null && typeof address === "object") resolve(address.port);
        else reject(new Error("No free port was found."));
      });
    });
  });
}

function accepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    const finish = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

export interface SshTunnel {
  port: number;
  close: () => void;
}

export async function openTunnel(host: string, remotePort: number, closed: () => void): Promise<SshTunnel> {
  const port = await freePort();
  const child: ChildProcess = spawn(
    SSH,
    [
      ...COMMON_OPTIONS,
      "-o",
      "ExitOnForwardFailure=yes",
      "-L",
      `127.0.0.1:${port}:127.0.0.1:${remotePort}`,
      "--",
      requireHost(host),
      "cat",
    ],
    { stdio: ["pipe", "ignore", "pipe"] },
  );
  child.stdin?.on("error", () => undefined);
  let problem = "";
  let ended = false;
  let ready = false;
  child.stderr?.setEncoding("utf8").on("data", (text: string) => {
    problem = (problem + text).slice(-ERROR_LIMIT);
  });
  const end = () => {
    if (ended) return;
    ended = true;
    if (ready) closed();
  };
  child.once("error", (error) => {
    problem = error.message;
    end();
  });
  child.once("exit", end);
  const deadline = Date.now() + TUNNEL_START_MS;
  while (!ended && Date.now() < deadline) {
    if (await accepts(port)) {
      if (ended) break;
      ready = true;
      return { port, close: () => child.kill("SIGTERM") };
    }
    await delay(TUNNEL_PROBE_MS);
  }
  child.kill("SIGTERM");
  throw new SshFailure(problem.trim() || "The connection to the other computer did not open.", null);
}
