import { execFile } from "node:child_process";
import { Effect } from "effect";

const UNLOAD_TIMEOUT_MS = 10_000;
const LSOF_TIMEOUT_MS = 3_000;
const LSOF = "/usr/sbin/lsof";

export function ollamaModelUnloader(origin: string): (model: string) => Effect.Effect<boolean> {
  const url = `${origin}/api/generate`;
  return (model) =>
    Effect.tryPromise(async (signal) => {
      const response = await fetch(url, {
        method: "POST",
        signal: AbortSignal.any([signal, AbortSignal.timeout(UNLOAD_TIMEOUT_MS)]),
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ model, keep_alive: 0, stream: false }),
      });
      await response.arrayBuffer();
      return response.ok;
    }).pipe(Effect.catch(() => Effect.succeed(false)));
}

function portOf(address: string): string {
  return address.slice(address.lastIndexOf(":") + 1);
}

export function othersConnected(lsof: string, serverPort: string, ownPid: number): boolean {
  const own = new Set<string>();
  const clients = new Set<string>();
  let pid = 0;
  for (const line of lsof.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    if (!line.startsWith("n")) continue;
    const [local, remote] = line.slice(1).split("->");
    if (!local || !remote) continue;
    if (portOf(remote) === serverPort) {
      clients.add(portOf(local));
      if (pid === ownPid) own.add(portOf(local));
    }
    if (portOf(local) === serverPort) clients.add(portOf(remote));
  }
  return [...clients].some((client) => !own.has(client));
}

export function otherOllamaClients(origin: string, platform: NodeJS.Platform): () => Effect.Effect<boolean> {
  const url = new URL(origin);
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  if (platform !== "darwin") return () => Effect.succeed(false);
  return () =>
    Effect.callback<string, Error>((resume) => {
      const child = execFile(
        LSOF,
        ["-nP", `-iTCP:${port}`, "-sTCP:ESTABLISHED", "-Fpn"],
        { encoding: "utf8", timeout: LSOF_TIMEOUT_MS },
        (error, stdout, stderr) => {
          const nothingFound = error?.code === 1 && stdout === "" && stderr === "";
          resume(error && !nothingFound ? Effect.fail(error) : Effect.succeed(stdout));
        },
      );
      return Effect.sync(() => {
        child.kill();
      });
    }).pipe(
      Effect.map((text) => othersConnected(text, port, process.pid)),
      Effect.catch(() => Effect.succeed(true)),
    );
}
