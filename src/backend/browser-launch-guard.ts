import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { createMarionLogger, toLogValue } from "@marion/logging";

const logger = createMarionLogger("browser-launch-guard");

export const NO_BROWSER_SSH_CONNECTION = "127.0.0.1 0 127.0.0.1 0";

const NO_OP_OPENER = "#!/bin/sh\nexit 0\n";

export const BROWSER_OPENER_COMMANDS = ["open", "xdg-open"] as const;

let shimFolder: string | null | undefined;

function makeNoOpOpenerFolder(): string | null {
  try {
    const folder = mkdtempSync(join(tmpdir(), "marion-no-browser-"));
    for (const name of BROWSER_OPENER_COMMANDS) writeFileSync(join(folder, name), NO_OP_OPENER, { mode: 0o700 });
    return folder;
  } catch (error) {
    logger.warn("Marion Agent could not make the no-browser opener folder.", { cause: toLogValue(error) });
    return null;
  }
}

export function noOpOpenerFolder(platform: NodeJS.Platform = process.platform): string | null {
  if (platform === "win32") return null;
  if (shimFolder === undefined) shimFolder = makeNoOpOpenerFolder();
  return shimFolder;
}

export function browserSuppressionEnv(
  basePath: string | undefined,
  platform: NodeJS.Platform = process.platform,
  opener: string | null = noOpOpenerFolder(platform),
): Record<string, string> {
  const env: Record<string, string> = { SSH_CONNECTION: NO_BROWSER_SSH_CONNECTION, NO_OPEN_BROWSER: "1" };
  if (platform === "win32") return env;
  env.BROWSER = "/usr/bin/false";
  const path = [opener, basePath].filter((part): part is string => Boolean(part)).join(delimiter);
  if (path) env.PATH = path;
  return env;
}
