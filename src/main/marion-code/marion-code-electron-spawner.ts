import { utilityProcess } from "electron";
import type { MarionCodeProcessHandle, MarionCodeSpawner } from "./marion-code-service";

export const spawnElectronMarionCodeServer: MarionCodeSpawner = (
  entryPath,
  args,
  env,
  cwd,
): MarionCodeProcessHandle => {
  const child = utilityProcess.fork(entryPath, [...args], {
    cwd,
    env,
    serviceName: "Marion Code",
    stdio: ["ignore", "pipe", "pipe"],
  });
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
