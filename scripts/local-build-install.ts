import { existsSync, renameSync, rmSync } from "node:fs";

export const QUIT_WAIT_MS = 45_000;

const QUIT_POLL_MS = 250;

export interface AppInstall {
  readonly builtApp: string;
  readonly installedApp: string;
  readonly stagedApp: string;
  readonly trashedApp: string;
  readonly copy: (from: string, to: string) => void;
  readonly rename?: (from: string, to: string) => void;
  readonly isRunning: () => boolean;
  readonly requestQuit: () => string | null;
  readonly open: () => void;
  readonly quitWaitMs?: number;
}

export interface CommandResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: Error;
}

function commandFailure(result: CommandResult): string {
  return result.stderr.trim() || result.error?.message || `exit code ${result.status}`;
}

export function readAppRunning(result: CommandResult): boolean {
  const answer = result.stdout.trim();
  if (result.status === 0 && (answer === "true" || answer === "false")) return answer === "true";
  throw new Error(
    `osascript could not tell if Marion Agent runs (${commandFailure(result)}). The installed app was not changed. Quit Marion Agent and run the command again.`,
  );
}

export function readQuitRequest(result: CommandResult): string | null {
  return result.status === 0 ? null : commandFailure(result);
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function installApp(install: AppInstall): Promise<{ readonly trashed: boolean }> {
  const { builtApp, installedApp, stagedApp, copy } = install;
  const removeStaged = () => rmSync(stagedApp, { recursive: true, force: true });
  const isRunning = () => existsSync(installedApp) && install.isRunning();
  let wasRunning = false;
  let trashed = false;
  try {
    wasRunning = isRunning();
    removeStaged();
    copy(builtApp, stagedApp);
    if (isRunning()) {
      wasRunning = true;
      await quitApp(install);
    }
    trashed = swapInstalledApp(install);
  } catch (error) {
    if (wasRunning) reopenInstalledApp(install, error);
    throw error;
  } finally {
    if (existsSync(stagedApp)) removeStaged();
  }
  try {
    install.open();
  } catch (error) {
    throw new Error(`The new version is installed, but it did not open. Open Marion Agent yourself. ${reason(error)}`, {
      cause: error,
    });
  }
  return { trashed };
}

async function quitApp({ isRunning, requestQuit, quitWaitMs = QUIT_WAIT_MS }: AppInstall): Promise<void> {
  let problem = requestQuit();
  const stillRuns = () => {
    try {
      return isRunning();
    } catch (error) {
      problem = reason(error);
      return true;
    }
  };
  const deadline = Date.now() + quitWaitMs;
  while (stillRuns()) {
    if (Date.now() >= deadline) {
      const detail = problem === null ? "" : ` osascript failed: ${problem}`;
      throw new Error(
        `Marion Agent did not quit. The installed app was not changed. Quit it and run the command again. If it closes later, open it yourself.${detail}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(QUIT_POLL_MS, quitWaitMs)));
  }
}

function swapInstalledApp({ installedApp, stagedApp, trashedApp, rename = renameSync }: AppInstall): boolean {
  const trashed = existsSync(installedApp);
  if (trashed) rename(installedApp, trashedApp);
  try {
    rename(stagedApp, installedApp);
  } catch (error) {
    if (trashed) restoreInstalledApp(trashedApp, installedApp, rename, error);
    throw error;
  }
  return trashed;
}

function reopenInstalledApp({ installedApp, isRunning, open }: AppInstall, cause: unknown): void {
  if (!existsSync(installedApp)) return;
  try {
    if (isRunning()) return;
  } catch {}
  try {
    open();
  } catch (error) {
    throw new Error(
      `The new app was not installed (${reason(cause)}), and the old app could not be opened again (${reason(error)}). Open Marion Agent yourself.`,
      { cause },
    );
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
