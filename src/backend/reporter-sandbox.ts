import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isProjectFolder } from "./agent/reporter-build-guard";
import { workspaceTemporaryPaths } from "./agent/workspace-sandbox";
import {
  canConfineProcesses,
  realPaths,
  regexText,
  SANDBOX_EXEC,
  type SpawnTarget,
  sbplString,
} from "./process-confinement";

export interface ReporterSandbox {
  readonly writableRoots: readonly string[];
  readonly grantedFolders?: readonly string[];
  readonly protectedFolders?: readonly string[];
}

const PLAIN_HOME_FOLDERS = ["Desktop", "Documents", "Downloads", "Movies", "Music", "Pictures"] as const;
const PROJECT_AREAS = ["/Users", "/Volumes"] as const;

export function canSandboxReporter(platform: NodeJS.Platform = process.platform): boolean {
  return canConfineProcesses(platform) && existsSync(SANDBOX_EXEC);
}

export function reporterSandboxProfile(sandbox: ReporterSandbox, home = homedir()): string {
  const granted = sandbox.grantedFolders ?? [];
  const subpaths = (paths: readonly string[]) =>
    [...new Set(paths.flatMap(realPaths))].map((path) => `(subpath ${sbplString(path)})`).join(" ");
  const regexes = (paths: readonly string[], tail: string) =>
    [...new Set(paths.flatMap(realPaths))].map((path) => `(regex ${sbplString(`^${regexText(path)}${tail}`)})`);
  const plainFolders = [...PLAIN_HOME_FOLDERS.map((name) => join(home, name)), ...granted].filter(
    (folder) => !isProjectFolder(folder),
  );
  const looseFiles = regexes(plainFolders, "/[^/]+$").join(" ");
  const protectedFolders = sandbox.protectedFolders ?? [];
  return [
    "(version 1)",
    "(allow default)",
    `(deny file-write* ${subpaths([home, ...PROJECT_AREAS, ...granted])})`,
    `(allow file-write* ${subpaths([join(home, "Library")])} ${regexes([home], "/\\.[^/]+").join(" ")})`,
    ...(looseFiles
      ? [`(allow file-write* (require-all (require-any ${looseFiles}) (require-not (vnode-type DIRECTORY))))`]
      : []),
    '(deny file-write* (regex #"/worktrees/"))',
    `(allow file-write* ${subpaths([...sandbox.writableRoots, ...workspaceTemporaryPaths()])})`,
    ...(protectedFolders.length > 0 ? [`(deny file-write* ${subpaths(protectedFolders)})`] : []),
    "",
  ].join("\n");
}

export function reporterSpawnTarget(target: SpawnTarget, sandbox: ReporterSandbox): SpawnTarget {
  return {
    command: SANDBOX_EXEC,
    args: ["-p", reporterSandboxProfile(sandbox), target.command, ...target.args],
  };
}
