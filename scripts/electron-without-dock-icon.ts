import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const INFO = join(
  dirname(dirname(fileURLToPath(import.meta.url))),
  "node_modules/electron/dist/Electron.app/Contents/Info.plist",
);

if (process.platform === "darwin" && existsSync(INFO)) {
  execFileSync("/usr/bin/plutil", ["-replace", "LSUIElement", "-bool", "true", INFO]);
}
