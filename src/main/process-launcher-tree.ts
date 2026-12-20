import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { PROCESS_LAUNCHER_STOP_GRACE_MS } from "./process-launcher-protocol";

export function signalLauncherTree(pid: number, signal: "SIGTERM" | "SIGKILL"): void {
  if (!Number.isSafeInteger(pid) || pid <= 1) return;
  if (process.platform === "win32") {
    const program = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    const result = spawnSync(program, ["/pid", String(pid), "/t", ...(signal === "SIGKILL" ? ["/f"] : [])], {
      stdio: "ignore",
      windowsHide: true,
      timeout: PROCESS_LAUNCHER_STOP_GRACE_MS,
    });
    if (result.status === 0 || signal !== "SIGKILL") return;
  }
  try {
    process.kill(process.platform === "win32" ? pid : -pid, signal);
  } catch {
    return;
  }
}
