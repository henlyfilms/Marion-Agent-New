import { isAbsolute, join } from "node:path";
import { Effect } from "effect";
import { isExecutable, loginSearchPath } from "../cli";

const GH_EXECUTABLE = process.platform === "win32" ? "gh.exe" : "gh";

export const githubCliInstalled = Effect.fn("GitHubCli.installed")(function* () {
  const folders = (yield* loginSearchPath()).filter((folder) => isAbsolute(folder));
  for (const folder of folders) if (yield* isExecutable(join(folder, GH_EXECUTABLE))) return true;
  return false;
});
