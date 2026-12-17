import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMarionLogger } from "@marion/logging";
import type { ReporterShellSandbox } from "./agent/reporter-build-guard";
import { isMissingFileError } from "./file-errors";
import { SANDBOX_EXEC } from "./process-confinement";
import { canSandboxReporter, reporterSandboxProfile } from "./reporter-sandbox";

const logger = createMarionLogger("claude-reporter-shell");

const PROFILE_VARIABLE = "MARION_REPORTER_PROFILE";
const NO_LIMIT = "";
const WRAPPER = `#!/bin/sh
case "\${SHELL:-}" in
  */zsh | */bash) shell="$SHELL" ;;
  *) shell=/bin/zsh ;;
esac
case "$1" in
  *'pwd -P'* | *'eval '*)
    if [ -s "\${${PROFILE_VARIABLE}:-}" ]; then
      exec ${SANDBOX_EXEC} -f "$${PROFILE_VARIABLE}" "$shell" -c "$1"
    fi
    ;;
esac
exec "$shell" -c "$1"
`;

export interface ClaudeReporterShell extends ReporterShellSandbox {
  readonly environment: Readonly<Record<string, string>>;
}

export interface ClaudeReporterShellOptions {
  readonly stateDirectory: string | undefined;
  readonly agentId: string | null;
  readonly cwd: string;
  readonly additionalDirectories: readonly string[];
  readonly sharedFolder: string | undefined;
}

function writeWhenChanged(path: string, text: string, mode: number): void {
  try {
    if (readFileSync(path, "utf8") === text) return;
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }
  const staged = `${path}.${process.pid}.tmp`;
  writeFileSync(staged, text, { mode });
  chmodSync(staged, mode);
  renameSync(staged, path);
}

export function claudeReporterShell(options: ClaudeReporterShellOptions): ClaudeReporterShell | null {
  if (!canSandboxReporter()) return null;
  const folder = join(options.stateDirectory ?? join(tmpdir(), "marion-claude-state"), "reporter-shell");
  const owner = createHash("sha256")
    .update(`${options.agentId ?? ""}\0${options.cwd}`)
    .digest("hex")
    .slice(0, 32);
  const wrapper = join(folder, "shell.sh");
  const profilePath = join(folder, `${owner}.sb`);
  const writableRoots = [options.cwd, ...(options.sharedFolder === undefined ? [] : [options.sharedFolder])];
  const grantedFolders = options.additionalDirectories.filter((path) => !writableRoots.includes(path));
  const apply = (reporter: boolean): boolean => {
    try {
      const profile = reporter
        ? reporterSandboxProfile({ writableRoots, grantedFolders, protectedFolders: [folder] })
        : NO_LIMIT;
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeWhenChanged(wrapper, WRAPPER, 0o700);
      writeWhenChanged(profilePath, profile, 0o600);
      return reporter;
    } catch (error) {
      logger.warn("Marion Agent could not set the write limit of a Reporter's commands.", { error });
      return false;
    }
  };
  try {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeWhenChanged(wrapper, WRAPPER, 0o700);
  } catch (error) {
    logger.warn("Claude starts without the write limit for a Reporter's commands.", { error });
    return null;
  }
  return { apply, environment: { CLAUDE_CODE_SHELL_PREFIX: wrapper, [PROFILE_VARIABLE]: profilePath } };
}
