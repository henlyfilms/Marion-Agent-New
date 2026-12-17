import { existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export const MARION_CODE_DEV_HOME_VARIABLE = "MARION_DEV_MARION_CODE_HOME";

const SYSTEM_PATH = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];

export interface MarionCodeDevHome {
  readonly environment: Readonly<Record<string, string>>;
  readonly searchPath: string;
  readonly executable: (command: string) => string | null;
}

export function marionCodeDevHome(isPackaged: boolean, environment: NodeJS.ProcessEnv): MarionCodeDevHome | null {
  if (isPackaged) return null;
  const home = environment[MARION_CODE_DEV_HOME_VARIABLE]?.trim() ?? "";
  if (home.length === 0 || !isAbsolute(home)) return null;
  const bin = join(home, "bin");
  return {
    environment: {
      HOME: home,
      CODEX_HOME: join(home, ".codex"),
      CLAUDE_CONFIG_DIR: join(home, ".claude"),
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local", "share"),
    },
    searchPath: [bin, ...SYSTEM_PATH].join(":"),
    executable: (command) => {
      const path = join(bin, command === "antigravity" ? "agy" : command);
      return existsSync(path) ? path : null;
    },
  };
}
