import { randomInt } from "node:crypto";
import { createServer } from "node:net";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { Effect } from "effect";
import { isMissingFileError } from "../../backend/file-errors";
import { readPreferenceFile, writePreferenceFile } from "../preference-file";

const logger = createMarionLogger("marion-code");

export const MARION_CODE_PORTS_FILE = "marion-code-ports-v1.json";

const FIRST_PORT = 21_000;
const LAST_PORT = 27_999;
const PORT_ATTEMPTS = 20;

export function reserveLoopbackPort(requested = 0): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen({ port: requested, host: "127.0.0.1", exclusive: true }, () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not reserve a local port for Marion Code.")));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) reject(error);
        else resolvePort(port);
      });
    });
  });
}

const isFree = (port: number): Promise<boolean> =>
  reserveLoopbackPort(port).then(
    () => true,
    () => false,
  );

async function unusedPort(taken: readonly number[]): Promise<number> {
  for (let attempt = 0; attempt < PORT_ATTEMPTS; attempt += 1) {
    const port = randomInt(FIRST_PORT, LAST_PORT + 1);
    if (!taken.includes(port) && (await isFree(port))) return port;
  }
  return reserveLoopbackPort();
}

function savedPorts(value: unknown): number[] {
  if (!isDynamicRecord(value) || value.version !== 1 || !Array.isArray(value.ports)) return [];
  const ports = value.ports.filter(
    (port): port is number => Number.isInteger(port) && port >= FIRST_PORT && port <= LAST_PORT,
  );
  return ports.length === 2 && ports[0] !== ports[1] ? ports : [];
}

export async function allocateMarionCodePorts(path: string): Promise<number[]> {
  const saved = await Effect.runPromise(
    readPreferenceFile(path, savedPorts).pipe(
      Effect.catch(({ cause }) => {
        if (!isMissingFileError(cause)) logger.warn("Could not read the Marion Code ports.", toLogValue(cause));
        return Effect.succeed<number[]>([]);
      }),
    ),
  );
  const ports: number[] = [];
  for (const port of saved) if (await isFree(port)) ports.push(port);
  while (ports.length < 2) ports.push(await unusedPort([...saved, ...ports]));
  if (saved.length === 0)
    await Effect.runPromise(
      writePreferenceFile(path, { version: 1, ports }).pipe(
        Effect.catch(({ cause }) =>
          Effect.sync(() => logger.warn("Could not save the Marion Code ports.", toLogValue(cause))),
        ),
      ),
    );
  return ports;
}
