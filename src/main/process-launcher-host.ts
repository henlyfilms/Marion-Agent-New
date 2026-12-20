import { type ChildProcess, spawn } from "node:child_process";
import {
  isProcessLauncherRequest,
  PROCESS_LAUNCHER_STOP_GRACE_MS,
  type ProcessLauncherEvent,
  type ProcessLauncherRequest,
} from "./process-launcher-protocol";
import { signalLauncherTree } from "./process-launcher-tree";

type Send = (event: ProcessLauncherEvent) => void;

const children = new Map<number, ChildProcess>();
let shuttingDown = false;
const stopping = new Set<number>();

function terminate(signal: "SIGTERM" | "SIGKILL"): void {
  for (const child of children.values()) if (child.pid !== undefined) stopping.add(child.pid);
  for (const pid of stopping) signalLauncherTree(pid, signal);
}

function shutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  terminate("SIGTERM");
  if (stopping.size === 0) process.exit(0);
  setTimeout(() => process.exit(0), PROCESS_LAUNCHER_STOP_GRACE_MS);
}

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
process.once("disconnect", shutdown);
process.once("exit", () => terminate("SIGKILL"));

function errorCode(error: unknown): string | null {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function start(request: Extract<ProcessLauncherRequest, { kind: "spawn" }>, send: Send): void {
  const { id } = request;
  let child: ChildProcess;
  try {
    child = spawn(request.command, [...request.args], {
      cwd: request.cwd,
      env: request.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
  } catch (error) {
    send({ kind: "error", id, message: errorMessage(error), code: errorCode(error), spawnFailed: true });
    return;
  }
  children.set(id, child);
  if (child.pid !== undefined) send({ kind: "spawned", id, pid: child.pid });
  for (const kind of ["stdout", "stderr"] as const) {
    const stream = child[kind];
    stream?.on("data", (data: Buffer) => {
      if (shuttingDown) return;
      stream.pause();
      send({ kind, id, data: new Uint8Array(data) });
    });
  }
  child.stdin?.on("error", () => {});
  child.stdout?.on("error", () => {});
  child.stderr?.on("error", () => {});
  child.on("error", (error) =>
    send({
      kind: "error",
      id,
      message: error.message,
      code: errorCode(error),
      spawnFailed: child.pid === undefined,
    }),
  );
  child.on("close", (code, signal) => {
    children.delete(id);
    send({ kind: "exit", id, code, signal });
  });
}

function accept(message: unknown, send: Send): void {
  if (shuttingDown || !isProcessLauncherRequest(message)) return;
  switch (message.kind) {
    case "shutdown":
      shutdown();
      return;
    case "resume":
      children.get(message.id)?.[message.stream]?.resume();
      return;
    case "spawn":
      start(message, send);
      return;
    case "stdin":
      children.get(message.id)?.stdin?.write(message.data);
      return;
    case "stdin-end":
      children.get(message.id)?.stdin?.end();
      return;
    case "kill":
      children.get(message.id)?.kill(message.signal);
      return;
  }
}

interface ParentPort {
  on(event: "message", listener: (message: { data: unknown }) => void): void;
  postMessage(value: unknown): void;
  start(): void;
}

function isParentPort(value: unknown): value is ParentPort {
  return typeof value === "object" && value !== null && "postMessage" in value && "start" in value;
}

const parentPort: ParentPort | undefined = isParentPort(process.parentPort) ? process.parentPort : undefined;

if (parentPort) {
  const send: Send = (event) => {
    if (!shuttingDown) parentPort.postMessage(event);
  };
  parentPort.on("message", (message) => accept(message.data, send));
  parentPort.start();
  send({ kind: "ready" });
} else if (process.send) {
  const post = process.send.bind(process);
  const send: Send = (event) => {
    if (process.connected && !shuttingDown)
      post(event, (error) => {
        if (error) shutdown();
      });
  };
  process.on("message", (message: unknown) => accept(message, send));
  send({ kind: "ready" });
}
