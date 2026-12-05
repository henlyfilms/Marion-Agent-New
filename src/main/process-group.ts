import type { ChildProcess } from "node:child_process";

export const PROCESS_GROUP_KILL_GRACE_MS = 5_000;

export function signalProcessGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    return;
  }
}

export function endProcessGroup(child: ChildProcess, graceMs: number = PROCESS_GROUP_KILL_GRACE_MS): void {
  if (child.pid === undefined) return;
  signalProcessGroup(child, "SIGTERM");
  const force = setTimeout(() => signalProcessGroup(child, "SIGKILL"), graceMs);
  force.unref();
  child.once("exit", () => {
    signalProcessGroup(child, "SIGKILL");
    clearTimeout(force);
  });
}
