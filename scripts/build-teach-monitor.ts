import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createMarionLogger } from "@marion/logging";

const logger = createMarionLogger("build-teach-monitor");
const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));

export const TEACH_MONITOR_SOURCE = join(projectRoot, "native", "teach-monitor", "main.swift");

export function teachMonitorOutput(root = projectRoot, architecture: string = process.arch): string {
  return join(root, "build", "teach-monitor", "darwin", architecture, "marion-teach-monitor");
}

export function buildTeachMonitor(output: string = teachMonitorOutput()): "built" | "current" {
  if (existsSync(output) && statSync(output).mtimeMs >= statSync(TEACH_MONITOR_SOURCE).mtimeMs) return "current";
  mkdirSync(dirname(output), { recursive: true });
  execFileSync("xcrun", ["swiftc", "-O", "-o", output, TEACH_MONITOR_SOURCE], { stdio: "inherit", timeout: 300_000 });
  return "built";
}

if (import.meta.main) {
  if (process.platform !== "darwin") {
    logger.info("The Mac recording helper is built only on macOS.");
  } else {
    const result = buildTeachMonitor();
    logger.info(result === "built" ? "Built the Mac recording helper." : "The Mac recording helper is current.");
  }
}
