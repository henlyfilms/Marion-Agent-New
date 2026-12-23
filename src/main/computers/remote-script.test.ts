// @vitest-environment node

import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { PhoneServer } from "../phone-access/phone-server";
import { BUSY_CHECK } from "./remote-script";

const SESSION = "session-of-the-link";

let folder = "";
let server: PhoneServer;
let working = false;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "marion-busy-"));
  working = false;
  server = new PhoneServer({
    rendererDirectory: folder,
    sessionMatches: (value) => value === SESSION,
    pair: () => null,
    invoke: () => undefined,
    fetchResource: async () => new Response(null, { status: 404 }),
    clientsChanged: () => undefined,
    resync: async () => [],
    image: async () => null,
    working: () => working,
  });
});

afterEach(async () => {
  await server.stop();
  await rm(folder, { recursive: true, force: true });
});

async function link(port: number, session = SESSION): Promise<void> {
  await writeFile(join(folder, "link.json"), JSON.stringify({ port, session }));
}

function unfinishedTurn(): void {
  const db = new DatabaseSync(join(folder, "marion.db"));
  db.exec("CREATE TABLE projection_turns (completed_at TEXT, started_at TEXT)");
  db.prepare("INSERT INTO projection_turns VALUES (NULL, ?)").run(new Date().toISOString());
  db.close();
}

function isBusy(): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", BUSY_CHECK, join(folder, "marion.db"), join(folder, "link.json")]);
    child.once("error", reject);
    child.once("exit", (code) => resolve(code === 0));
  });
}

it("asks the running app whether its bots work, whatever the database says", async () => {
  await link(await server.start(0));
  unfinishedTurn();
  expect(await isBusy()).toBe(false);
  working = true;
  expect(await isBusy()).toBe(true);
});

it("looks into the database when the app gives no answer", async () => {
  await link(await server.start(0), "wrong");
  expect(await isBusy()).toBe(false);
  unfinishedTurn();
  expect(await isBusy()).toBe(true);
  await rm(join(folder, "link.json"));
  expect(await isBusy()).toBe(true);
});
