import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { BROWSER_OPENER_COMMANDS, browserSuppressionEnv, noOpOpenerFolder } from "./browser-launch-guard";

const run = promisify(execFile);

describe("browserSuppressionEnv", () => {
  it("puts a no-op open and xdg-open first in PATH and turns off browser launches", () => {
    const env = browserSuppressionEnv("/usr/bin", "darwin", "/shim");
    expect(env).toEqual({
      SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
      NO_OPEN_BROWSER: "1",
      BROWSER: "/usr/bin/false",
      PATH: ["/shim", "/usr/bin"].join(delimiter),
    });
  });

  it("keeps PATH alone on Windows and sets no BROWSER command", () => {
    const env = browserSuppressionEnv("C:\\bin", "win32", null);
    expect(env).toEqual({ SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0", NO_OPEN_BROWSER: "1" });
  });

  it.skipIf(process.platform === "win32")("makes opener commands that exit without opening anything", async () => {
    const folder = noOpOpenerFolder();
    expect(folder).not.toBeNull();
    for (const name of BROWSER_OPENER_COMMANDS) {
      const opener = join(folder ?? "", name);
      expect(existsSync(opener)).toBe(true);
      const { stdout, stderr } = await run(opener, ["https://accounts.google.com/o/oauth2/auth"]);
      expect(stdout + stderr).toBe("");
    }
  });
});
