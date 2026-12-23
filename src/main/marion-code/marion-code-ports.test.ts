import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { allocateMarionCodePorts } from "./marion-code-ports";

let dir: string;
let path: string;
const servers: Server[] = [];

function occupy(port: number): Promise<void> {
  const server = createServer();
  servers.push(server);
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "marion-code-ports-"));
  path = join(dir, "ports.json");
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  rmSync(dir, { recursive: true, force: true });
});

describe("the ports of Marion Code", () => {
  it("stay the same from one start to the next, so saved settings stay", async () => {
    const first = await allocateMarionCodePorts(path);
    expect(new Set(first).size).toBe(2);
    expect(await allocateMarionCodePorts(path)).toEqual(first);
  });

  it("come back after another program used one of them", async () => {
    const first = await allocateMarionCodePorts(path);
    await occupy(first[0] ?? 0);
    const other = await allocateMarionCodePorts(path);
    expect(other).toHaveLength(2);
    expect(other[0]).toBe(first[1]);
    expect(first).not.toContain(other[1]);
    await new Promise((resolve) => servers.splice(0)[0]?.close(resolve));
    expect(await allocateMarionCodePorts(path)).toEqual(first);
  });

  it.each(["not json", '{"version":1,"ports":[80,443]}', '{"version":1,"ports":[21001]}', "[]"])(
    "are chosen again when the file holds %s",
    async (content) => {
      writeFileSync(path, content);
      const ports = await allocateMarionCodePorts(path);
      expect(new Set(ports).size).toBe(2);
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ version: 1, ports });
    },
  );

  it("are still given when the file cannot be saved", async () => {
    expect(await allocateMarionCodePorts(join(dir, "missing", "ports.json"))).toHaveLength(2);
  });
});
