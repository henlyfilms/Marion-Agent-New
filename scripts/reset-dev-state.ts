import { lstat, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, parse, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { isMissingFileError } from "../src/backend/file-errors";
import { type DevelopmentProfile, developmentUserDataName } from "../src/main/development-profile";
import { resolveDevelopmentAppDataRoot } from "./development-state-paths";
import { readScriptArguments } from "./script-arguments";
import { cleanupSeedOwnedTransfers, isDevelopmentProfileActive } from "./seed-dev-state";

const logger = createMarionLogger("reset-dev-state");

const developmentProfiles = ["app", "test-client"] as const satisfies readonly DevelopmentProfile[];
const legacyDevelopmentStateNames = ["Marion Agent Dev Host"] as const;

const USAGE = [
  "Usage: bun run dev:reset",
  "",
  "Deletes the app, test-client, and legacy host development profiles. It refuses while a",
  "dev app has one of them open. It takes no options.",
].join("\n");

function developmentStatePaths(appDataRoot: string): string[] {
  const safeRoot = resolve(appDataRoot);
  if (safeRoot === parse(safeRoot).root) {
    throw new Error("The application data root cannot be a filesystem root.");
  }

  return [
    ...developmentProfiles.map((profile) => developmentUserDataName(profile)),
    ...legacyDevelopmentStateNames,
  ].map((name) => {
    const target = resolve(safeRoot, name);
    if (dirname(target) !== safeRoot) {
      throw new Error(`Unsafe Marion Agent dev state path: ${target}`);
    }
    return target;
  });
}

async function resetDevelopmentState(
  appDataRoot: string,
  homeDirectory = homedir(),
  beforeDelete: (statePath: string) => void = () => {},
): Promise<string[]> {
  const existingPaths: string[] = [];
  for (const statePath of developmentStatePaths(appDataRoot)) {
    try {
      await lstat(statePath);
    } catch (error) {
      if (isMissingFileError(error)) {
        continue;
      }
      throw error;
    }
    existingPaths.push(statePath);
  }

  for (const statePath of existingPaths) {
    if (await isDevelopmentProfileActive(statePath)) {
      throw new Error(`Quit the Marion Agent dev app before you reset its state. ${statePath} is open.`);
    }
  }

  for (const statePath of existingPaths) {
    beforeDelete(statePath);
    await cleanupSeedOwnedTransfers(statePath, homeDirectory);
    await rm(statePath, { force: true, maxRetries: 3, recursive: true, retryDelay: 100 });
  }

  return existingPaths;
}

async function main(): Promise<void> {
  if (readScriptArguments({ usage: USAGE, options: {} }) === null) return;
  const appDataRoot = resolveDevelopmentAppDataRoot();
  const deletedPaths = await resetDevelopmentState(appDataRoot, homedir(), (statePath) => {
    logger.info(`Deleting ${statePath}`);
  });

  if (deletedPaths.length === 0) {
    logger.info("No Marion Agent development state was found.");
  } else {
    logger.info("Marion Agent development state reset.");
  }

  logger.info("Seed-owned transfer files were removed. Other shared files were not changed.");
  logger.info("Agent workspaces, ~/.codex, and ~/.claude were not changed.");
  logger.info("Downloaded provider CLIs were not changed.");
}

function isMainModule(): boolean {
  const entryPath = process.argv[1];
  return entryPath !== undefined && import.meta.url === pathToFileURL(resolve(entryPath)).href;
}

if (isMainModule()) {
  main().catch((error: unknown) => {
    logger.error(toLogValue(error));
    process.exitCode = 1;
  });
}
