import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const INFO = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "node_modules/electron/dist/Electron.app/Contents/Info.plist",
);

export function removeElectronDockIcon(): void {
  if (process.platform !== "darwin" || !existsSync(INFO)) return;
  execFileSync("/usr/bin/plutil", ["-replace", "LSUIElement", "-bool", "true", INFO]);
}

if (import.meta.main) removeElectronDockIcon();
