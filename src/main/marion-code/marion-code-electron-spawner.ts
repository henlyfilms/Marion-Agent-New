import { utilityProcess } from "electron";
import { logHelperProcessErrors } from "../helper-process-errors";
import type { MarionCodeProcessHandle, MarionCodeSpawner } from "./marion-code-service";

export const spawnElectronMarionCodeServer: MarionCodeSpawner = (
  entryPath,
  args,
  env,
  cwd,
): MarionCodeProcessHandle => {
  const emptyGitValues = Object.keys(env).filter((key) => /^GIT_CONFIG_VALUE_\d+$/u.test(key) && env[key] === "");
  const child = utilityProcess.fork(entryPath, [...args], {
    cwd,
    env: { ...env, MARION_CODE_EMPTY_GIT_VALUES: emptyGitValues.join(",") },
    serviceName: "Marion Code",
    stdio: ["ignore", "pipe", "pipe"],
  });
  logHelperProcessErrors(child, "Marion Code");
  return {
    onOutput: (listener) => {
      child.stdout?.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")));
      child.stderr?.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")));
    },
    onExit: (listener) => {
      child.once("exit", (code) => listener(code));
    },
    kill: () => {
      child.kill();
    },
    forceKill: () => {
      if (child.pid !== undefined) process.kill(child.pid, "SIGKILL");
    },
  };
};
