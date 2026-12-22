import { type ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { utilityProcess } from "electron";
import type { LaunchedProcess, ProcessLaunchOptions } from "../backend/process-launch";
import { logHelperProcessErrors } from "./helper-process-errors";
import {
  PROCESS_LAUNCHER_START_DEADLINE_MS,
  PROCESS_LAUNCHER_STOP_GRACE_MS,
  type ProcessLauncherEvent,
  type ProcessLauncherRequest,
} from "./process-launcher-protocol";
import { signalLauncherTree } from "./process-launcher-tree";

const logger = createMarionLogger("process-launcher");

const MAX_FAILED_HOST_STARTS = 3;

export interface ProcessLauncherHost {
  send(request: ProcessLauncherRequest): void;
  onEvent(listener: (event: ProcessLauncherEvent) => void): void;
  onExit(listener: (code: number) => void): void;
  kill(): void;
}

export function forkProcessLauncherHost(hostPath = join(__dirname, "process-launcher-host.js")): ProcessLauncherHost {
  const child = utilityProcess.fork(hostPath, [], {
    serviceName: "Marion Agent process launcher",
    stdio: "ignore",
  });
  logHelperProcessErrors(child, "Marion Agent process launcher");
  return {
    send: (request) => child.postMessage(request),
    onEvent: (listener) => {
      child.on("message", (event: ProcessLauncherEvent) => listener(event));
    },
    onExit: (listener) => {
      child.once("exit", listener);
    },
    kill: () => {
      child.kill();
    },
  };
}

interface ChildTarget {
  write(chunk: Buffer): void;
  end(): void;
  kill(signal: NodeJS.Signals): void;
}

class LauncherChild extends EventEmitter implements LaunchedProcess {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  killed = false;
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  #target: ChildTarget | null = null;
  #requestedSignal: NodeJS.Signals | null = null;
  #done = false;

  attach(target: ChildTarget): void {
    this.#target = target;
    this.stdin.on("data", (chunk: Buffer) => target.write(chunk));
    this.stdin.once("end", () => target.end());
    if (this.#requestedSignal) target.kill(this.#requestedSignal);
  }

  kill(signal: NodeJS.Signals = "SIGTERM"): boolean {
    if (this.#done) return false;
    this.killed = true;
    if (this.#target) this.#target.kill(signal);
    else this.#requestedSignal = signal;
    return true;
  }

  output(stream: "stdout" | "stderr", data: Uint8Array, resume: () => void): void {
    if (this.#done) return;
    this[stream].write(data, () => {
      if (!this.#done) resume();
    });
  }

  exited(code: number | null, signal: NodeJS.Signals | null): void {
    if (!this.#finish()) return;
    this.exitCode = code;
    this.signalCode = signal;
    this.emit("exit", code, signal);
  }

  failed(error: Error): void {
    if (!this.#finish()) return;
    if (this.listenerCount("error") > 0) this.emit("error", error);
  }

  #finish(): boolean {
    if (this.#done) return false;
    this.#done = true;
    this.stdin.destroy();
    this.stdout.end();
    this.stderr.end();
    return true;
  }
}

function definedEnvironment(env: ProcessLaunchOptions["env"]): Record<string, string> {
  const defined: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) if (value !== undefined) defined[key] = value;
  return defined;
}

function launchError(message: string, code: string | null): Error {
  return Object.assign(new Error(message), code ? { code } : {});
}

function spawnDirectly(child: LauncherChild, options: ProcessLaunchOptions, direct: Set<ChildProcess>): void {
  let spawned: ChildProcess;
  try {
    spawned = spawn(options.command, [...options.args], {
      cwd: options.cwd,
      env: definedEnvironment(options.env),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });
  } catch (error) {
    queueMicrotask(() => child.failed(error instanceof Error ? error : new Error(String(error))));
    return;
  }
  direct.add(spawned);
  for (const kind of ["stdout", "stderr"] as const) {
    const stream = spawned[kind];
    stream?.on("data", (data: Buffer) => {
      stream.pause();
      child.output(kind, data, () => stream.resume());
    });
  }
  spawned.stdin?.on("error", () => {});
  spawned.stdout?.on("error", () => {});
  spawned.stderr?.on("error", () => {});
  spawned.on("error", (error) => {
    if (spawned.pid === undefined) child.failed(error);
  });
  spawned.on("close", (code, signal) => {
    direct.delete(spawned);
    if (spawned.pid !== undefined) child.exited(code, signal);
  });
  child.attach({
    write: (chunk) => spawned.stdin?.write(chunk),
    end: () => spawned.stdin?.end(),
    kill: (signal) => spawned.kill(signal),
  });
}

interface PendingLaunch {
  readonly id: number;
  readonly child: LauncherChild;
  readonly options: ProcessLaunchOptions;
}

export class ProcessLauncher {
  readonly #startHost: () => ProcessLauncherHost;
  #host: ProcessLauncherHost | null = null;
  #ready = false;
  #startDeadline: ReturnType<typeof setTimeout> | undefined;
  #pending: PendingLaunch[] = [];
  readonly #children = new Map<number, LauncherChild>();
  readonly #leaders = new Map<number, number>();
  readonly #direct = new Set<ChildProcess>();
  #nextId = 1;
  #failedStarts = 0;
  #disposed = false;
  #disposal = Promise.resolve();

  constructor(startHost: () => ProcessLauncherHost = forkProcessLauncherHost) {
    this.#startHost = startHost;
  }

  readonly launch = (options: ProcessLaunchOptions): LaunchedProcess => {
    const child = new LauncherChild();
    if (this.#disposed) {
      queueMicrotask(() => child.failed(launchError(sourceText("error.app.launcherStopped"), "ECANCELED")));
      return child;
    }
    const host = this.#availableHost();
    if (!host) {
      spawnDirectly(child, options, this.#direct);
      return child;
    }
    const launch = { id: this.#nextId++, child, options };
    if (this.#ready) this.#spawnInHost(host, launch);
    else this.#pending.push(launch);
    return child;
  };

  dispose(): Promise<void> {
    if (this.#disposed) return this.#disposal;
    this.#disposed = true;
    this.#disposal = Promise.all([this.#stopHost(), this.#stopDirect()]).then(() => undefined);
    return this.#disposal;
  }

  async #stopDirect(): Promise<void> {
    const leaders = [...this.#direct].flatMap((child) => (child.pid === undefined ? [] : [child.pid]));
    if (leaders.length === 0) return;
    for (const pid of leaders) signalLauncherTree(pid, "SIGTERM");
    await delay(PROCESS_LAUNCHER_STOP_GRACE_MS);
    for (const pid of leaders) signalLauncherTree(pid, "SIGKILL");
  }

  #availableHost(): ProcessLauncherHost | null {
    if (this.#host) return this.#host;
    if (this.#disposed || this.#failedStarts >= MAX_FAILED_HOST_STARTS) return null;
    let host: ProcessLauncherHost;
    try {
      host = this.#startHost();
    } catch (error) {
      this.#failedStarts += 1;
      logger.warn("Could not start the process launcher.", toLogValue(error));
      return null;
    }
    this.#host = host;
    this.#ready = false;
    host.onEvent((event) => {
      if (this.#host === host) this.#accept(host, event);
    });
    host.onExit((code) => {
      if (this.#host === host) this.#lostHost(code);
    });
    this.#startDeadline = setTimeout(() => {
      if (this.#host !== host || this.#ready) return;
      logger.warn("The process launcher did not start in time.");
      void this.#stopHost();
    }, PROCESS_LAUNCHER_START_DEADLINE_MS);
    return host;
  }

  #accept(host: ProcessLauncherHost, event: ProcessLauncherEvent): void {
    if (event.kind === "ready") {
      clearTimeout(this.#startDeadline);
      this.#ready = true;
      this.#failedStarts = 0;
      const pending = this.#pending;
      this.#pending = [];
      for (const launch of pending) this.#spawnInHost(host, launch);
      return;
    }
    const child = this.#children.get(event.id);
    if (!child) return;
    switch (event.kind) {
      case "spawned":
        this.#leaders.set(event.id, event.pid);
        return;
      case "stdout":
      case "stderr":
        child.output(event.kind, event.data, () => {
          if (this.#host === host && this.#children.get(event.id) === child)
            host.send({ kind: "resume", id: event.id, stream: event.kind });
        });
        return;
      case "error":
        if (!event.spawnFailed) return;
        this.#leaders.delete(event.id);
        this.#children.delete(event.id);
        child.failed(launchError(event.message, event.code));
        return;
      case "exit":
        this.#leaders.delete(event.id);
        this.#children.delete(event.id);
        child.exited(event.code, event.signal);
        return;
    }
  }

  #spawnInHost(host: ProcessLauncherHost, { id, child, options }: PendingLaunch): void {
    this.#children.set(id, child);
    host.send({
      kind: "spawn",
      id,
      command: options.command,
      args: [...options.args],
      cwd: options.cwd,
      env: definedEnvironment(options.env),
    });
    child.attach({
      write: (chunk) => host.send({ kind: "stdin", id, data: new Uint8Array(chunk) }),
      end: () => host.send({ kind: "stdin-end", id }),
      kill: (signal) => host.send({ kind: "kill", id, signal }),
    });
  }

  #lostHost(code: number): void {
    if (!this.#ready) this.#failedStarts += 1;
    if (!this.#disposed) logger.warn("The process launcher stopped.", { code, ready: this.#ready });
    for (const pid of this.#leaders.values()) signalLauncherTree(pid, "SIGKILL");
    this.#release();
  }

  #stopHost(): Promise<void> {
    const host = this.#host;
    if (!host) return Promise.resolve();
    if (!this.#ready) this.#failedStarts += 1;
    const leaders = [...this.#leaders.values()];
    this.#release();
    return new Promise<void>((finish) => {
      const stopRemaining = () => {
        for (const pid of leaders.splice(0)) signalLauncherTree(pid, "SIGKILL");
      };
      const force = () => {
        stopRemaining();
        try {
          host.kill();
        } catch (error) {
          logger.warn("Could not stop the process launcher.", toLogValue(error));
        }
        finish();
      };
      const deadline = setTimeout(force, PROCESS_LAUNCHER_STOP_GRACE_MS * 2);
      deadline.unref();
      host.onExit((code) => {
        clearTimeout(deadline);
        if (code !== 0) stopRemaining();
        finish();
      });
      try {
        host.send({ kind: "shutdown" });
      } catch {
        clearTimeout(deadline);
        force();
      }
    });
  }

  #release(): void {
    clearTimeout(this.#startDeadline);
    this.#host = null;
    this.#ready = false;
    const pending = this.#pending;
    this.#pending = [];
    this.#leaders.clear();
    for (const launch of pending) {
      if (this.#disposed) launch.child.failed(launchError(sourceText("error.app.launcherStopped"), "ECANCELED"));
      else spawnDirectly(launch.child, launch.options, this.#direct);
    }
    const children = [...this.#children.values()];
    this.#children.clear();
    for (const child of children) child.exited(null, "SIGKILL");
  }
}
