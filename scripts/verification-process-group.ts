import type { ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

export async function stopVerificationGroup(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined || pid < 2 || pid === process.pid) return;
  const signal = (value: NodeJS.Signals | 0): boolean => {
    try {
      return process.kill(-pid, value);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ESRCH") return false;
      if (error instanceof Error && "code" in error && error.code === "EPERM") return true;
      throw error;
    }
  };
  for (const value of ["SIGTERM", "SIGKILL"] as const) {
    if (!signal(value)) return;
    const until = performance.now() + 2_000;
    while (performance.now() < until) {
      if (!signal(0)) return;
      await delay(25);
    }
  }
  if (signal(0)) throw new Error(`Package verification group ${pid} did not stop.`);
}
