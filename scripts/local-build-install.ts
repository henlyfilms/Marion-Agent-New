import { existsSync, renameSync, rmSync } from "node:fs";

export const QUIT_WAIT_MS = 45_000;

export interface AppSwap {
  readonly builtApp: string;
  readonly installedApp: string;
  readonly stagedApp: string;
  readonly trashedApp: string;
  readonly copy: (from: string, to: string) => void;
  readonly rename?: (from: string, to: string) => void;
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function swapInstalledApp(swap: AppSwap): { readonly trashed: boolean } {
  const { builtApp, installedApp, stagedApp, trashedApp, copy, rename = renameSync } = swap;
  const removeStaged = () => rmSync(stagedApp, { recursive: true, force: true });
  removeStaged();
  let trashed = false;
  try {
    copy(builtApp, stagedApp);
    if (existsSync(installedApp)) {
      rename(installedApp, trashedApp);
      trashed = true;
    }
    rename(stagedApp, installedApp);
    return { trashed };
  } catch (error) {
    if (trashed) restoreInstalledApp(trashedApp, installedApp, rename, error);
    throw error;
  } finally {
    if (existsSync(stagedApp)) removeStaged();
  }
}

function restoreInstalledApp(
  trashedApp: string,
  installedApp: string,
  rename: (from: string, to: string) => void,
  cause: unknown,
): void {
  try {
    rename(trashedApp, installedApp);
  } catch (error) {
    throw new Error(
      `The new app was not installed (${reason(cause)}), and the old app could not be moved back (${reason(error)}). The old app is at ${trashedApp}.`,
      { cause },
    );
  }
}

export function releaseNotesStep(version: string, fragments: readonly string[], changelog: string): "prepare" | "sync" {
  const waiting = fragments.filter((name) => name.endsWith(".md") && name !== "README.md");
  const hasSection = changelog.includes(`## [${version}]`);
  if (hasSection && waiting.length > 0) {
    throw new Error(
      `CHANGELOG.md already has a section for ${version}, but these notes still wait in changelog.d/: ${waiting.join(", ")}. Move them into that section and delete the files, then run the command again.`,
    );
  }
  if (hasSection) return "sync";
  if (waiting.length > 0) return "prepare";
  throw new Error(`Write the release notes for ${version} in changelog.d/ first. See docs/RELEASING.md#release-notes.`);
}
