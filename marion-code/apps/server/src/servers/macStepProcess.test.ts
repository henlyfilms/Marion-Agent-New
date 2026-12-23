// @effect-diagnostics nodeBuiltinImport:off globalTimers:off
import { assert, it } from "vitest";
import * as NodeChildProcess from "node:child_process";
import { once } from "node:events";
import * as NodeURL from "node:url";

const processModule = NodeURL.pathToFileURL(`${import.meta.dirname}/macStepProcess.ts`).href;

/** A server of its own that starts a long command under a guard and then says its number. */
const startServer = async (afterStart: string) => {
  const server = NodeChildProcess.spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { spawn } from "node:child_process";
       const { guardProcessGroup } = await import(${JSON.stringify(processModule)});
       const command = spawn("/bin/sh", ["-c", "sleep 60; true"], { detached: true, stdio: "ignore" });
       const guard = guardProcessGroup(command.pid);
       console.log(command.pid);
       ${afterStart}
       setInterval(() => undefined, 1000);`,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const [line] = (await once(server.stdout, "data")) as [Buffer];
  return { server, group: Number(line.toString()) };
};
const isAlive = (group: number) => {
  try {
    process.kill(-group, 0);
    return true;
  } catch {
    return false;
  }
};
const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

it("ends the command when the server is killed", async () => {
  const { server, group } = await startServer("");
  assert.isTrue(isAlive(group));
  server.kill("SIGKILL");
  for (let tries = 0; tries < 200 && isAlive(group); tries++) await wait(25);
  assert.isFalse(isAlive(group));
});

it("leaves the group alone after the step is done", async () => {
  const { server, group } = await startServer("guard.done();");
  await wait(300);
  server.kill("SIGKILL");
  await wait(700);
  const alive = isAlive(group);
  process.kill(-group, "SIGKILL");
  assert.isTrue(alive);
});
