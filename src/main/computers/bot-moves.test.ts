import { chmod, cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";
import {
  agentFingerprint,
  agentRowCounts,
  checkAgentRows,
  MOVED_TABLES,
  packAgentRows,
  unpackAgentRows,
} from "../../backend/agent-move/agent-rows";
import { addBot, addEvent, insert, TIME } from "../../backend/agent-move/agent-rows-fixture";
import { MarionDatabase } from "../../backend/marion-database";
import { removeTree } from "../../backend/remove-tree";
import { BotMoves, type MovePlace } from "./bot-moves";
import { copyTree, exists, readManifest } from "./bot-package";
import { localStation, type StationApi } from "./move-channel";
import { type BotBelongings, type MovableBot, type MovableBots, MoveStation } from "./move-station";

const AGENT = "agent-one";
const OPERATIONS = ["pack", "receive", "release", "adopt", "finish", "settle"] as const;
type Operation = (typeof OPERATIONS)[number];

interface Fault {
  place: string;
  operation: Operation | "send" | "removeMovedAgent" | "adoptMovedAgent" | "adoptMovedLearning";
  when: "before" | "after";
}

let template: string;
let root: string;
let fault: Fault | null;
const databases: MarionDatabase[] = [];

beforeAll(async () => {
  template = await mkdtemp(join(tmpdir(), "marion-moves-template-"));
  const database = new MarionDatabase(template);
  await Effect.runPromise(database.initialize());
  database.close();
});

afterAll(() => rm(template, { recursive: true, force: true }));

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "marion-moves-"));
  fault = null;
});

afterEach(async () => {
  for (const database of databases.splice(0)) database.close();
  await removeTree(root);
});

function trips(place: string, operation: Fault["operation"], when: Fault["when"]): void {
  if (fault?.place !== place || fault.operation !== operation || fault.when !== when) return;
  fault = null;
  throw new Error("power cut");
}

class Computer {
  readonly held = new Set<string>();
  readonly keys: BotBelongings = { keys: [], complete: true, autoApprove: null };
  roster: MovableBot[] = [];
  online = true;
  vaultBroken = false;
  station: MoveStation;

  constructor(
    readonly name: string,
    readonly database: MarionDatabase,
  ) {
    this.station = this.#station();
  }

  get userData(): string {
    return join(root, this.name, "userdata");
  }

  get marionRoot(): string {
    return join(root, this.name, "Marion");
  }

  workspace(): string {
    return join(this.marionRoot, "Agents", AGENT);
  }

  async restart(): Promise<void> {
    this.held.clear();
    this.station = this.#station();
    await this.station.load();
    this.station.open();
    this.station.started();
  }

  api(): StationApi {
    const own = localStation(this.station);
    const wrap =
      <Input extends readonly unknown[], Result>(operation: Operation, work: (...input: Input) => Promise<Result>) =>
      async (...input: Input): Promise<Result> => {
        trips(this.name, operation, "before");
        const result = await work(...input);
        trips(this.name, operation, "after");
        return result;
      };
    return {
      ...own,
      pack: wrap("pack", own.pack),
      receive: wrap("receive", own.receive),
      release: wrap("release", own.release),
      adopt: wrap("adopt", own.adopt),
      finish: wrap("finish", own.finish),
      settle: wrap("settle", own.settle),
    };
  }

  place(host: string | null): MovePlace {
    return {
      id: host ?? "local",
      name: this.name,
      host,
      station: this.api(),
      online: () => this.online,
    };
  }

  #station(): MoveStation {
    const db = this.database.connection;
    const service: MovableBots = {
      holdAgentForMove: (id) => void this.held.add(id),
      holdAgentForCopy: (id) => void this.held.add(id),
      flushMovedAgent: () => undefined,
      movedAgentSettled: () => undefined,
      keepAgentStillForMove: (id) => void this.held.add(id),
      releaseAgentFromMove: (id) => void this.held.delete(id),
      agentMoveFingerprint: (id) => agentFingerprint(db, id),
      agentMoveMark: () => "",
      packAgentForMove: (id, pack) => packAgentRows(db, id, pack),
      checkMovedAgent: (id, pack, paths, restored = false) =>
        checkAgentRows(db, id, pack, { paths, restored, adopt: () => undefined }),
      adoptMovedAgent: ({ agentId, packPath, paths, profile, leftAt }) => {
        trips(this.name, "adoptMovedAgent", "before");
        unpackAgentRows(db, agentId, packPath, {
          paths,
          restored: leftAt === null,
          adopt: ({ agentJson }) => {
            const agent = JSON.parse(profile(agentJson));
            db.prepare(
              "INSERT INTO projection_agents (agent_id, thread_id, model, updated_at, sort_order, agent_json, last_event_sequence) VALUES (?, ?, 'm', '', 0, ?, 0)",
            ).run(agentId, `marion-thread-${agentId}`, JSON.stringify(agent));
            this.roster = [...this.roster, agent];
          },
        });
        trips(this.name, "adoptMovedAgent", "after");
      },
      adoptMovedLearning: () => trips(this.name, "adoptMovedLearning", "before"),
      removeMovedAgent: async (id) => {
        trips(this.name, "removeMovedAgent", "before");
        for (const { name, rows } of [...MOVED_TABLES].reverse())
          db.prepare(`DELETE FROM ${name} WHERE ${rows.replaceAll(":agent", "?1")}`).run(id);
        db.prepare("DELETE FROM projection_agents WHERE agent_id = ?").run(id);
        this.roster = this.roster.filter((agent) => agent.id !== id);
        trips(this.name, "removeMovedAgent", "after");
      },
      listAgents: () => this.roster,
      channelPlaces: () => [],
      rejoinChannel: () => undefined,
    };
    return new MoveStation({
      home: () => ({ userData: this.userData, marionRoot: this.marionRoot, claudeHomes: [], codexHomes: [] }),
      service,
      connection: () => db,
      providerHome: (provider) => join(root, this.name, provider),
      hasAccount: () => false,
      hasBrowserProfile: () => false,
      belongings: async () => this.keys,
      giveBelongings: async (_agent, { keys, complete }) => {
        if (this.vaultBroken) throw new Error("no vault");
        if (complete) this.keys.keys = keys;
      },
      changed: () => undefined,
    });
  }
}

async function computer(name: string): Promise<Computer> {
  const folder = join(root, name, "userdata");
  await mkdir(dirname(folder), { recursive: true });
  await cp(template, folder, { recursive: true });
  const database = new MarionDatabase(folder);
  await Effect.runPromise(database.initialize());
  databases.push(database);
  const made = new Computer(name, database);
  await made.restart();
  return made;
}

async function setup(): Promise<{ mac: Computer; laptop: Computer }> {
  const mac = await computer("mac");
  const laptop = await computer("laptop");
  for (let index = 0; index < 3; index += 1) addEvent(laptop.database.connection, `noise-${index}`, "thread", "noise");
  addBot(mac.database.connection, AGENT, `marion-thread-${AGENT}`, mac.marionRoot);
  mac.roster = [{ id: AGENT, name: "One", provider: "claude", additionalFolders: ["/mac/footage"] }];
  mac.database.connection
    .prepare("UPDATE projection_agents SET agent_json = ? WHERE agent_id = ?")
    .run(JSON.stringify(mac.roster[0]), AGENT);
  mac.keys.keys = [{ name: "SOME_KEY", value: "secret" }];
  await mkdir(join(mac.workspace(), "empty"), { recursive: true });
  await writeFile(join(mac.workspace(), "notes.md"), "version 1");
  return { mac, laptop };
}

function conductor(mac: Computer, ...others: Computer[]): BotMoves {
  const at = (host: string) => {
    const found = others.find(({ name }) => name === host);
    if (!found) throw new Error("no such computer");
    return found;
  };
  return new BotMoves({
    station: mac.station,
    here: () => mac.place(null),
    places: () => others.map((other) => other.place(other.name)),
    providerReady: async () => true,
    send: async (host, folder, agentId) => {
      trips("mac", "send", "before");
      const target = join(at(host).userData, "bot-moves", "incoming", agentId);
      await removeTree(target);
      await copyTree(folder, target);
      trips("mac", "send", "after");
    },
    fetch: async ({ host, agentId, target, previous }) => {
      trips("mac", "send", "before");
      await removeTree(target);
      await copyTree(join(at(host).userData, "bot-moves", "outgoing", agentId), target);
      const old = previous === null ? null : join(previous, "files", "workspace", "notes.md");
      const packed = join(target, "files", "workspace", "notes.md");
      if (old !== null && previous !== null) {
        const mark = async (folder: string) =>
          (await readManifest(folder)).files.find(({ path }) => path === "workspace/notes.md")?.digest;
        if ((await mark(previous)) === (await mark(target))) await cp(old, packed);
      }
      trips("mac", "send", "after");
    },
    changed: () => undefined,
  });
}

function owners(...computers: Computer[]): Computer[] {
  return computers.filter(({ roster }) => roster.some(({ id }) => id === AGENT));
}

async function expectWhole(owner: Computer, text: string): Promise<void> {
  const counts = agentRowCounts(owner.database.connection, AGENT);
  expect(counts.projection_thread_messages).toBe(1);
  expect(counts.projection_agent_memories).toBe(1);
  expect(counts.projection_mailbox_messages).toBe(1);
  expect(await readFile(join(owner.workspace(), "notes.md"), "utf8")).toBe(text);
  expect(await exists(join(owner.workspace(), "empty"))).toBe(true);
  expect(owner.held.has(AGENT)).toBe(false);
  expect(owner.keys.keys).toEqual([{ name: "SOME_KEY", value: "secret" }]);
}

it("moves a bot there and back with its newest files, and gives it its folders of the Mac again", async () => {
  const { mac, laptop } = await setup();
  await conductor(mac, laptop).move(AGENT, "laptop");
  expect(owners(mac, laptop)).toEqual([laptop]);
  await expectWhole(laptop, "version 1");
  expect(laptop.roster[0]?.additionalFolders).toBeUndefined();
  expect(mac.station.away()).toHaveLength(1);
  await writeFile(join(laptop.workspace(), "notes.md"), "version 2");
  await conductor(mac, laptop).move(AGENT, "local");
  expect(owners(mac, laptop)).toEqual([mac]);
  await expectWhole(mac, "version 2");
  expect(mac.roster[0]?.additionalFolders).toEqual(["/mac/footage"]);
  expect(mac.station.away()).toEqual([]);
  expect((await mac.station.report()).moves).toEqual([]);
  expect((await laptop.station.report()).moves).toEqual([]);
});

const FAULTS: Fault[] = (["before", "after"] as const).flatMap((when) => [
  { place: "mac", operation: "send" as const, when },
  ...["mac", "laptop"].flatMap((place) =>
    [...OPERATIONS, "adoptMovedAgent" as const, "removeMovedAgent" as const].map((operation) => ({
      place,
      operation,
      when,
    })),
  ),
]);

it.each(FAULTS)("keeps one whole bot after a power cut: $place $operation $when", async (cut) => {
  const { mac, laptop } = await setup();
  for (const to of ["laptop", "local"]) {
    const [before] = owners(mac, laptop);
    fault = { ...cut };
    await conductor(mac, laptop)
      .move(AGENT, to)
      .catch(() => undefined);
    fault = null;
    await mac.restart();
    await laptop.restart();
    await conductor(mac, laptop).settle(laptop.place("laptop"));
    const [owner, ...others] = owners(mac, laptop);
    expect(others).toEqual([]);
    expect(owner).toBeDefined();
    if (owner) await expectWhole(owner, "version 1");
    expect((await mac.station.report()).moves).toEqual([]);
    expect((await laptop.station.report()).moves).toEqual([]);
    if (owner === before) await conductor(mac, laptop).move(AGENT, to);
    expect(owners(mac, laptop)).toEqual([to === "local" ? mac : laptop]);
  }
});

it.each(FAULTS)("never lets two computers run the bot when both stop: $place $operation $when", async (cut) => {
  const { mac, laptop } = await setup();
  fault = { ...cut };
  await conductor(mac, laptop)
    .move(AGENT, "laptop")
    .catch(() => undefined);
  fault = null;
  await mac.restart();
  await laptop.restart();
  const free = owners(mac, laptop).filter(({ held }) => !held.has(AGENT));
  expect(free.length).toBeLessThanOrEqual(1);
});

it("copies a changed bot for safety, and restores it when its computer is gone", async () => {
  const { mac, laptop } = await setup();
  const moves = conductor(mac, laptop);
  await moves.move(AGENT, "laptop");
  await writeFile(join(laptop.workspace(), "notes.md"), "version 2");
  addEvent(laptop.database.connection, "later", "thread", `marion-thread-${AGENT}`);
  laptop.database.connection.prepare("UPDATE projection_threads SET last_event_sequence = 99, title = 'new'").run();
  await moves.copyFrom(laptop.place("laptop"));
  expect(laptop.held.has(AGENT)).toBe(false);
  await expect(moves.restore(AGENT)).rejects.toThrow("reachable");
  laptop.online = false;
  await moves.restore(AGENT);
  await expectWhole(mac, "version 2");
  expect(mac.roster[0]?.additionalFolders).toEqual(["/mac/footage"]);
  await writeFile(join(mac.workspace(), "notes.md"), "version 3");
  laptop.online = true;
  await moves.settle(laptop.place("laptop"));
  expect(owners(mac, laptop)).toEqual([mac]);
  await expectWhole(mac, "version 3");
});

it("still has the earlier safety copy after a power cut between the two copies", async () => {
  const { mac, laptop } = await setup();
  await conductor(mac, laptop).move(AGENT, "laptop");
  const away = mac.station.folder("away", AGENT);
  await rename(away, `${away}.previous`);
  await mkdir(`${away}.fresh.1.partial`);
  await mac.restart();
  expect(await readdir(dirname(away))).toEqual([AGENT]);
  laptop.online = false;
  await conductor(mac, laptop).restore(AGENT);
  await expectWhole(mac, "version 1");
});

function free(...computers: Computer[]): Computer[] {
  return owners(...computers).filter(({ held }) => !held.has(AGENT));
}

async function addNote(owner: Computer, text: string): Promise<void> {
  await writeFile(join(owner.workspace(), "notes.md"), text);
  const db = owner.database.connection;
  addEvent(db, text, "thread", `marion-thread-${AGENT}`);
  db.prepare("UPDATE projection_threads SET title = ? WHERE agent_id = ?").run(text, AGENT);
}

it("leaves a move with one computer alone while it checks another computer", async () => {
  const { mac, laptop } = await setup();
  const server = await computer("server");
  const moves = conductor(mac, laptop, server);
  const request = { agentId: AGENT, moveId: "m", computerId: "laptop" };
  await mac.station.pack(request, "move");
  await copyTree(mac.station.folder("outgoing", AGENT), laptop.station.folder("incoming", AGENT));
  await laptop.station.receive(request);
  await mac.station.release(request);
  await laptop.station.adopt(request, { keys: mac.keys.keys, complete: true, autoApprove: null });
  await moves.settle(server.place("server"));
  expect(free(mac, laptop, server)).toEqual([laptop]);
  expect((await mac.station.report()).moves).toHaveLength(1);
  await moves.settle(laptop.place("laptop"));
  expect(owners(mac, laptop, server)).toEqual([laptop]);
  await expectWhole(laptop, "version 1");
});

it("moves a bot again after it was kept here or restored", async () => {
  const { mac, laptop } = await setup();
  const request = { agentId: AGENT, moveId: "first", computerId: "laptop" };
  await mac.station.pack(request, "move");
  await mac.station.release(request);
  await conductor(mac, laptop).keepHere(AGENT);
  await conductor(mac, laptop).move(AGENT, "laptop");
  for (let round = 0; round < 2; round += 1) await conductor(mac, laptop).settle(laptop.place("laptop"));
  expect(free(mac, laptop)).toEqual([laptop]);
  laptop.online = false;
  await conductor(mac, laptop).restore(AGENT);
  const fresh = await computer("new-laptop");
  await conductor(mac, fresh).move(AGENT, "new-laptop");
  await conductor(mac, fresh).settle(fresh.place("new-laptop"));
  expect(free(mac, fresh)).toEqual([fresh]);
  laptop.online = true;
  await conductor(mac, laptop, fresh).settle(laptop.place("laptop"));
  expect(owners(mac, laptop, fresh)).toEqual([fresh]);
});

it.each(["adoptMovedAgent", "adoptMovedLearning"] as const)(
  "completes a restore after a power cut in it: %s",
  async (operation) => {
    const { mac, laptop } = await setup();
    await conductor(mac, laptop).move(AGENT, "laptop");
    laptop.online = false;
    fault = { place: "mac", operation, when: operation === "adoptMovedAgent" ? "after" : "before" };
    await conductor(mac, laptop)
      .restore(AGENT)
      .catch(() => undefined);
    fault = null;
    await mac.restart();
    await mac.station.report();
    expect(free(mac)).toEqual([mac]);
    laptop.online = true;
    for (let round = 0; round < 2; round += 1) await conductor(mac, laptop).settle(laptop.place("laptop"));
    expect(owners(mac, laptop)).toEqual([mac]);
    await expectWhole(mac, "version 1");
    expect((await mac.station.report()).moves).toEqual([]);
  },
);

it("keeps a bot here for good when its arrival on the other computer never ends", async () => {
  const { mac, laptop } = await setup();
  fault = { place: "laptop", operation: "adoptMovedLearning", when: "before" };
  const moves = conductor(mac, laptop);
  const place = laptop.place("laptop");
  await Promise.all([moves.move(AGENT, "laptop").catch(() => undefined)]);
  laptop.online = false;
  if (mac.held.has(AGENT)) await moves.keepHere(AGENT);
  laptop.online = true;
  for (let round = 0; round < 2; round += 1) await moves.settle(place);
  expect(free(mac, laptop)).toHaveLength(1);
  expect((await laptop.station.report()).moves).toEqual([]);
});

it("restores the newest package when the other computer dies during the way home", async () => {
  const { mac, laptop } = await setup();
  await conductor(mac, laptop).move(AGENT, "laptop");
  await addNote(laptop, "version 2");
  fault = { place: "mac", operation: "adoptMovedAgent", when: "before" };
  laptop.online = true;
  const request = { agentId: AGENT, moveId: "home", computerId: "laptop" };
  await laptop.station.pack(request, "move");
  await copyTree(laptop.station.folder("outgoing", AGENT), mac.station.folder("incoming", AGENT));
  await mac.station.receive(request);
  await laptop.station.release(request);
  fault = null;
  laptop.online = false;
  await conductor(mac, laptop).restore(AGENT);
  await expectWhole(mac, "version 2");
  laptop.online = true;
  await conductor(mac, laptop).settle(laptop.place("laptop"));
  expect(owners(mac, laptop)).toEqual([mac]);
});

it("stops a move when a file changes on the way", async () => {
  const { mac, laptop } = await setup();
  const request = { agentId: AGENT, moveId: "m", computerId: "laptop" };
  await mac.station.pack(request, "move");
  await writeFile(join(mac.workspace(), "late.md"), "late");
  await expect(mac.station.release(request)).rejects.toThrow("changed");
  await mac.station.cancel(request);
  expect(free(mac, laptop)).toEqual([mac]);
});

it("keeps a file that was written after the bot left", async () => {
  const { mac, laptop } = await setup();
  const request = { agentId: AGENT, moveId: "m", computerId: "laptop" };
  await mac.station.pack(request, "move");
  await mac.station.release(request);
  await writeFile(join(mac.workspace(), "late.md"), "late");
  await mac.station.finish(request);
  const aside = join(mac.userData, "bot-moves", "set-aside");
  const [kept] = await readdir(aside);
  expect(await readFile(join(aside, kept ?? "", "late.md"), "utf8")).toBe("late");
  expect(owners(mac, laptop)).toEqual([]);
});

it("replaces a damaged safety copy, and leaves no packed copy behind", async () => {
  const { mac, laptop } = await setup();
  const moves = conductor(mac, laptop);
  await moves.move(AGENT, "laptop");
  await writeFile(join(mac.station.folder("away", AGENT), "files", "workspace", "notes.md"), "broken");
  addEvent(laptop.database.connection, "later", "thread", `marion-thread-${AGENT}`);
  await moves.copyFrom(laptop.place("laptop"));
  const kept = join(mac.station.folder("away", AGENT), "files", "workspace", "notes.md");
  expect(await readFile(kept, "utf8")).toBe("version 1");
  expect(await readdir(join(laptop.userData, "bot-moves", "outgoing"))).toEqual([]);
  await chmod(join(laptop.workspace(), "notes.md"), 0o000);
  addEvent(laptop.database.connection, "later still", "thread", `marion-thread-${AGENT}`);
  await moves.copyFrom(laptop.place("laptop"));
  expect(await readdir(join(laptop.userData, "bot-moves", "outgoing"))).toEqual([]);
  expect(laptop.held.has(AGENT)).toBe(false);
  await chmod(join(laptop.workspace(), "notes.md"), 0o600);
});

it("moves folders that nobody may write to", async () => {
  const { mac, laptop } = await setup();
  const locked = join(mac.workspace(), "mod", "pkg");
  await mkdir(locked, { recursive: true });
  await writeFile(join(locked, "a.go"), "x");
  await chmod(locked, 0o555);
  const moves = conductor(mac, laptop);
  await moves.move(AGENT, "laptop");
  await addNote(laptop, "version 2");
  await moves.copyFrom(laptop.place("laptop"));
  await moves.move(AGENT, "local");
  await expectWhole(mac, "version 2");
  expect(await readFile(join(locked, "a.go"), "utf8")).toBe("x");
});

it("takes over keys that changed or went away on the other computer", async () => {
  const { mac, laptop } = await setup();
  const moves = conductor(mac, laptop);
  await moves.move(AGENT, "laptop");
  laptop.keys.keys = [{ name: "NEW_KEY", value: "new" }];
  await moves.move(AGENT, "local");
  expect(mac.keys.keys).toEqual([{ name: "NEW_KEY", value: "new" }]);
});

it("puts the older of two copies aside when a computer comes back from an old backup", async () => {
  const { mac, laptop } = await setup();
  const saved = join(root, "saved");
  await cp(join(mac.userData, "bot-moves"), saved, { recursive: true });
  const roster = mac.roster;
  await conductor(mac, laptop).move(AGENT, "laptop");
  await addNote(laptop, "version 2");
  await removeTree(join(mac.userData, "bot-moves"));
  await cp(saved, join(mac.userData, "bot-moves"), { recursive: true });
  addBot(mac.database.connection, `${AGENT}-x`, "marion-thread-x", mac.marionRoot);
  mac.database.connection
    .prepare(
      "INSERT INTO projection_agents (agent_id, thread_id, model, updated_at, sort_order, agent_json, last_event_sequence) VALUES (?, ?, 'm', '', 0, ?, 0)",
    )
    .run(AGENT, `marion-thread-${AGENT}`, JSON.stringify(roster[0]));
  mac.roster = roster;
  await mkdir(mac.workspace(), { recursive: true });
  await writeFile(join(mac.workspace(), "old.md"), "old");
  await mac.restart();
  const moves = conductor(mac, laptop);
  await chmod(join(mac.workspace(), "old.md"), 0o000);
  expect(await moves.settle(laptop.place("laptop"))).toBe(false);
  expect((await mac.station.report()).moves).toEqual([]);
  await chmod(join(mac.workspace(), "old.md"), 0o600);
  expect(await moves.settle(laptop.place("laptop"))).toBe(true);
  expect(free(mac, laptop)).toEqual([laptop]);
  await expectWhole(laptop, "version 2");
  expect(await readdir(join(mac.userData, "bot-moves", "set-aside"))).toHaveLength(1);
});

async function asideNotes(owner: Computer): Promise<string[]> {
  const aside = join(owner.userData, "bot-moves", "set-aside");
  const kept: string[] = [];
  for (const name of (await exists(aside)) ? await readdir(aside) : [])
    if (await exists(join(aside, name, "manifest.json")))
      kept.push(await readFile(join(aside, name, "files", "workspace", "notes.md"), "utf8"));
  return kept;
}

function addMessage(owner: Computer, id: string, thread = `marion-thread-${AGENT}`): void {
  const sequence = addEvent(owner.database.connection, id, "thread", thread);
  insert(owner.database.connection, "projection_thread_messages", {
    thread_id: thread,
    message_id: id,
    author: "user",
    status: "completed",
    item_type: "message",
    created_at: TIME,
    ordinal: 9,
    message_json: "{}",
    last_event_sequence: sequence,
  });
}

it.each(["copy", "move"])("keeps the newer safety copy when the laptop went back to an old state: %s", async (way) => {
  const { mac, laptop } = await setup();
  const moves = conductor(mac, laptop);
  await moves.move(AGENT, "laptop");
  await addNote(laptop, "version 2");
  addMessage(laptop, "newest");
  await moves.copyFrom(laptop.place("laptop"));
  const db = laptop.database.connection;
  db.exec("DELETE FROM projection_thread_messages WHERE message_id = 'newest'");
  await writeFile(join(laptop.workspace(), "notes.md"), "version 1");
  addEvent(db, "other work", "thread", `marion-thread-${AGENT}`);
  laptop.keys.keys = [];
  if (way === "copy") for (let pass = 0; pass < 2; pass += 1) await moves.copyFrom(laptop.place("laptop"));
  else await moves.move(AGENT, "local");
  expect(await asideNotes(mac)).toEqual(["version 2"]);
  expect(mac.keys.keys).toEqual([{ name: "SOME_KEY", value: "secret" }]);
});

it("copies changed files and keys although the chat did not change", async () => {
  const { mac, laptop } = await setup();
  const moves = conductor(mac, laptop);
  await moves.move(AGENT, "laptop");
  await moves.copyFrom(laptop.place("laptop"));
  laptop.keys.keys = [...laptop.keys.keys, { name: "NEW_KEY", value: "new" }];
  await moves.copyFrom(laptop.place("laptop"));
  expect(mac.keys.keys).toHaveLength(2);
  await writeFile(join(laptop.workspace(), "notes.md"), "version 3");
  await moves.copyFrom(laptop.place("laptop"));
  laptop.online = false;
  await moves.restore(AGENT);
  expect(await readFile(join(mac.workspace(), "notes.md"), "utf8")).toBe("version 3");
  expect(await asideNotes(mac)).toEqual([]);
});

it("restores a bot although the database has old broken rows, also of this bot", async () => {
  const { mac, laptop } = await setup();
  await conductor(mac, laptop).move(AGENT, "laptop");
  for (const { database } of [mac, laptop]) {
    database.connection.exec("PRAGMA foreign_keys = OFF");
    database.connection.exec(
      "INSERT INTO projection_deleted_thread_messages (thread_id, message_id, deleted_at) VALUES ('gone', 'm', '')",
    );
  }
  laptop.database.connection.exec("DELETE FROM projection_provider_sessions");
  for (const { database } of [mac, laptop]) database.connection.exec("PRAGMA foreign_keys = ON");
  await conductor(mac, laptop).copyFrom(laptop.place("laptop"));
  await expect(conductor(mac, laptop).move(AGENT, "local")).rejects.toThrow();
  laptop.online = false;
  await conductor(mac, laptop).restore(AGENT);
  await expectWhole(mac, "version 1");
  expect(mac.database.connection.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
});

it("uses the safety copy when a package that arrived cannot be used", async () => {
  const { mac, laptop } = await setup();
  await conductor(mac, laptop).move(AGENT, "laptop");
  const request = { agentId: AGENT, moveId: "home", computerId: "laptop" };
  await laptop.station.pack(request, "move");
  await copyTree(laptop.station.folder("outgoing", AGENT), mac.station.folder("incoming", AGENT));
  await mac.station.receive(request);
  await laptop.station.release(request);
  await writeFile(join(mac.station.folder("incoming", AGENT), "rows.db"), "broken");
  laptop.online = false;
  await conductor(mac, laptop).restore(AGENT);
  await expectWhole(mac, "version 1");
  laptop.online = true;
  for (let round = 0; round < 2; round += 1) await conductor(mac, laptop).settle(laptop.place("laptop"));
  expect(free(mac, laptop)).toEqual([mac]);
  expect((await laptop.station.report()).moves).toEqual([]);
});

it("never removes the keys here after the other computer could not save them", async () => {
  const { mac, laptop } = await setup();
  const moves = conductor(mac, laptop);
  laptop.vaultBroken = true;
  await moves.move(AGENT, "laptop");
  laptop.vaultBroken = false;
  laptop.keys.keys = [];
  await moves.copyFrom(laptop.place("laptop"));
  await moves.move(AGENT, "local");
  expect(mac.keys.keys).toEqual([{ name: "SOME_KEY", value: "secret" }]);
});

it("makes no extra copy when the owner deletes a chat of the bot", async () => {
  const { mac, laptop } = await setup();
  const moves = conductor(mac, laptop);
  await moves.move(AGENT, "laptop");
  const db = laptop.database.connection;
  db.exec(`INSERT INTO projection_threads SELECT 'side', agent_id, title, NULL, created_at, updated_at, last_event_sequence
    FROM projection_threads WHERE thread_id = 'marion-thread-${AGENT}'`);
  addMessage(laptop, "side message", "side");
  await moves.copyFrom(laptop.place("laptop"));
  db.exec("DELETE FROM projection_threads WHERE thread_id = 'side'");
  const event = addEvent(db, "deleted", "agent-threads", AGENT);
  db.prepare("UPDATE orchestration_events SET event_type = ?, payload_json = ? WHERE sequence = ?").run(
    "agent-thread.deleted",
    JSON.stringify({ threadIds: ["side"] }),
    event,
  );
  await moves.copyFrom(laptop.place("laptop"));
  expect(await asideNotes(mac)).toEqual([]);
});
