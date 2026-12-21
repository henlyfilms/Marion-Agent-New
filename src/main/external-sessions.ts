import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ExternalSessionApp } from "@marion/contracts/ipc";
import { app, shell } from "electron";
import { resolveAntigravityCli, resolveClaudeCli, resolveCodexCli } from "../backend/cli";
import { runCauseEffect } from "../backend/effect-boundary";
import { ExternalSessions } from "../backend/external-sessions/external-sessions";
import type { SessionCli } from "../backend/external-sessions/session-processes";

const CLI_AGE_MS = 5 * 60_000;
const RESOLVERS = {
  claude: resolveClaudeCli,
  codex: resolveCodexCli,
  antigravity: resolveAntigravityCli,
} as const;

function sessionsHome(): string {
  if (app.isPackaged) return homedir();
  return process.env.MARION_EXTERNAL_SESSIONS_HOME ?? join(app.getPath("userData"), "external-sessions-home");
}

export function createExternalSessions(executablePath: (app: ExternalSessionApp) => string | null): ExternalSessions {
  const home = sessionsHome();
  const resolved = new Map<ExternalSessionApp, { at: number; cli: Promise<SessionCli> }>();
  const claudeConfigDirectory = (app.isPackaged && process.env.CLAUDE_CONFIG_DIR) || join(home, ".claude");
  return new ExternalSessions({
    claudeConfigDirectory,
    claudeDesktopDirectory: join(home, "Library", "Application Support", "Claude", "claude-code-sessions"),
    codexHome: (app.isPackaged && process.env.CODEX_HOME) || join(home, ".codex"),
    geminiHome: join(home, ".gemini"),
    claudePluginSource: app.isPackaged
      ? join(process.resourcesPath, "claude-replies")
      : resolve(__dirname, "../../resources/claude-replies"),
    resolveCli: (provider) => {
      const known = resolved.get(provider);
      if (known && Date.now() - known.at < CLI_AGE_MS) return known.cli;
      const cli = runCauseEffect(RESOLVERS[provider]({ bundledExecutable: executablePath(provider) }));
      resolved.set(provider, { at: Date.now(), cli });
      cli.catch(() => resolved.delete(provider));
      return cli;
    },
    openLink: (url) => shell.openExternal(url),
  });
}
