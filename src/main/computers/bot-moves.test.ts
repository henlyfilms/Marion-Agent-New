import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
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
import { addBot, addEvent } from "../../backend/agent-move/agent-rows-fixture";
import { MarionDatabase } from "../../backend/marion-database";
import { BotMoves, type MovePlace } from "./bot-moves";
import { copyTree, exists } from "./bot-package";
import { localStation, type StationApi } from "./move-channel";
import { type BotBelongings, type MovableBot, type MovableBots, MoveStation } from "./move-station";

const AGENT = "agent-one";
const OPERATIONS = ["pack", "receive", "release", "adopt", "finish", "settle"] as const;
type Operation = (typeof OPERATIONS)[number];

interface Fault {
  place: string;
  operation: Operation | "send" | "removeMovedAgent" | "adoptMovedAgent";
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
  await rm(root, { recursive: true, force: true });
});

function trips(place: string, operation: Fault["operation"], when: Fault["when"]): void {
  if (fault?.place !== place || fault.operation !== operation || fault.when !== when) return;
  fault = null;
  throw new Error("power cut");
}

class Computer {
  readonly held = new Set<string>();
  readonly keys: BotBelongings = { keys: [], autoApprove: null };
  roster: MovableBot[] = [];
  online = true;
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
      id: host === null ? "local" : this.name,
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
      keepAgentStillForMove: (id) => void this.held.add(id),
      releaseAgentFromMove: (id) => void this.held.delete(id),
      agentMoveFingerprint: (id) => agentFingerprint(db, id),
      packAgentForMove: (id, pack) => packAgentRows(db, id, pack),
      checkMovedAgent: (id, pack, paths) => checkAgentRows(db, id, pack, { paths, adopt: () => undefined }),
      adoptMovedAgent: ({ agentId, packPath, paths, profile }) => {
        trips(this.name, "adoptMovedAgent", "before");
        unpackAgentRows(db, agentId, packPath, {
          paths,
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
      adoptMovedLearning: () => undefined,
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
      giveBelongings: async (_agent, belongings) => {
        if (belongings.keys.length > 0) this.keys.keys = belongings.keys;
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

function conductor(mac: Computer, laptop: Computer): BotMoves {
  return new BotMoves({
    station: mac.station,
    here: () => mac.place(null),
    places: () => [laptop.place("laptop")],
    providerReady: async () => true,
    send: async (_host, folder, agentId) => {
      trips("mac", "send", "before");
      const target = join(laptop.userData, "bot-moves", "incoming", agentId);
      await rm(target, { recursive: true, force: true });
      await copyTree(folder, target);
      trips("mac", "send", "after");
    },
    fetch: async ({ agentId, target }) => {
      trips("mac", "send", "before");
      await rm(target, { recursive: true, force: true });
      await copyTree(join(laptop.userData, "bot-moves", "outgoing", agentId), target);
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
  expect(mac.station.restored()).toEqual([]);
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
