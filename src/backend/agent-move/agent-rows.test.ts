import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it } from "vitest";
import { databaseRows, requiredStringColumn } from "../database/database-rows";
import { MarionDatabase } from "../marion-database";
import {
  agentFingerprint,
  agentRowCounts,
  checkAgentRows,
  MOVED_TABLES,
  packAgentRows,
  rebaseStoredPaths,
  STAYING_TABLES,
  unpackAgentRows,
} from "./agent-rows";
import { addBot, addEvent, insert, TIME } from "./agent-rows-fixture";

const AGENT = "agent-one";
const THREAD = "marion-thread-agent-one";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "marion-move-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function openDatabase(name: string): Promise<DatabaseSync> {
  const database = new MarionDatabase(join(root, name));
  await Effect.runPromise(database.initialize());
  return database.connection;
}

function column(db: DatabaseSync, sql: string, name: string): string {
  return requiredStringColumn(databaseRows(db.prepare(sql).all())[0] ?? {}, name);
}

it("decides for each table that names a bot or a chat if it moves", async () => {
  const db = await openDatabase("schema");
  const known = new Set([...MOVED_TABLES.map(({ name }) => name), ...STAYING_TABLES]);
  const tied = databaseRows(
    db
      .prepare(
        `SELECT DISTINCT t.name AS name FROM sqlite_master AS t JOIN pragma_table_info(t.name) AS c
         WHERE t.type = 'table' AND (c.name LIKE '%agent_id' OR c.name IN ('thread_id', 'routine_id', 'memory_id', 'session_id'))`,
      )
      .all(),
  ).map((row) => requiredStringColumn(row, "name"));
  expect(tied.filter((name) => !known.has(name))).toEqual([]);
});

it("moves all rows of one bot, with new event numbers and paths, and leaves other bots alone", async () => {
  const source = await openDatabase("source");
  const target = await openDatabase("target");
  addBot(source, "agent-other", "marion-thread-agent-other", "/mac");
  addBot(source, AGENT, THREAD, "/mac");
  for (let index = 0; index < 5; index += 1) addEvent(target, `target-${index}`, "thread", "unrelated");
  insert(source, "projection_queue_state", {
    agent_id: "__mailbox__",
    paused: 0,
    metadata_json: JSON.stringify({ idempotency: { mine: `${AGENT}-mail`, other: "agent-other-mail" } }),
    last_event_sequence: 0,
  });
  insert(target, "projection_queue_state", {
    agent_id: "__mailbox__",
    paused: 0,
    metadata_json: JSON.stringify({ idempotency: { kept: "x" } }),
    last_event_sequence: 0,
  });
  const pack = join(root, "pack.db");
  const fingerprint = agentFingerprint(source, AGENT);
  const packed = packAgentRows(source, AGENT, pack);
  expect(agentFingerprint(source, AGENT)).toBe(fingerprint);
  const adopted: string[] = [];
  const options = {
    paths: [{ from: "/mac", to: "/linux" }],
    adopt: ({ agentJson }: { agentJson: string }) => adopted.push(agentJson),
  };
  checkAgentRows(target, AGENT, pack, options);
  expect(agentRowCounts(target, AGENT).projection_threads).toBe(0);
  expect(adopted).toEqual([]);
  unpackAgentRows(target, AGENT, pack, options);
  expect(adopted).toEqual([JSON.stringify({ id: AGENT })]);
  const arrived = agentRowCounts(target, AGENT);
  for (const { name } of MOVED_TABLES) expect(arrived[name], name).toBe(packed[name]);
  expect(agentRowCounts(target, "agent-other").projection_threads).toBe(0);
  expect(column(target, "SELECT path FROM projection_attachments", "path")).toBe("/linux/Shared/a.png");
  expect(column(target, "SELECT message_json FROM projection_mailbox_messages", "message_json")).toContain(
    "/linux/Shared/a.png",
  );
  expect(column(target, "SELECT message_json FROM projection_thread_messages", "message_json")).toBe(
    column(source, `SELECT message_json FROM projection_thread_messages WHERE thread_id = '${THREAD}'`, "message_json"),
  );
  expect(
    databaseRows(
      target
        .prepare(
          `SELECT c.through_sequence = e.sequence AS same, s.revision AS revision FROM thread_event_compaction AS c
           JOIN orchestration_events AS e ON e.event_id = '${AGENT}-e1' JOIN agent_memory_selections AS s`,
        )
        .all(),
    ),
  ).toEqual([{ same: 1, revision: 7 }]);
  expect(
    JSON.parse(
      column(
        target,
        "SELECT metadata_json FROM projection_queue_state WHERE agent_id = '__mailbox__'",
        "metadata_json",
      ),
    ),
  ).toEqual({ idempotency: { kept: "x", mine: `${AGENT}-mail` } });
});

it("changes nothing when the target has other data under the same name, or when adopting fails", async () => {
  const source = await openDatabase("source");
  const target = await openDatabase("target");
  addBot(source, AGENT, THREAD, "/mac");
  const pack = join(root, "pack.db");
  packAgentRows(source, AGENT, pack);
  const refuse = {
    paths: [],
    adopt: () => {
      throw new Error("refused");
    },
  };
  expect(() => unpackAgentRows(target, AGENT, pack, refuse)).toThrow("refused");
  expect(agentRowCounts(target, AGENT).projection_threads).toBe(0);
  insert(target, "projection_threads", {
    thread_id: THREAD,
    agent_id: "someone-else",
    title: "other",
    created_at: TIME,
    updated_at: TIME,
    last_event_sequence: 0,
  });
  expect(() => checkAgentRows(target, AGENT, pack, { paths: [], adopt: () => undefined })).toThrow(
    "This computer already has other data",
  );
});

it("changes only paths of files inside the moved folders", () => {
  const changes = [{ from: "/mac/Marion", to: "/home/h/Marion" }];
  expect(rebaseStoredPaths("/mac/Marion/a", changes)).toBe("/home/h/Marion/a");
  expect(rebaseStoredPaths("/mac/Marionette/a", changes)).toBe("/mac/Marionette/a");
  expect(rebaseStoredPaths('{"text":"/mac/Marion/a","files":[{"path":"/mac/Marion/a"}]}', changes)).toBe(
    '{"text":"/mac/Marion/a","files":[{"path":"/home/h/Marion/a"}]}',
  );
});

it("takes back a bot although rows of its files stayed here and changed on the other computer", async () => {
  const here = await openDatabase("source");
  const there = await openDatabase("target");
  addBot(here, AGENT, THREAD, "/mac");
  const options = { paths: [], adopt: () => undefined };
  const go = join(root, "go.db");
  packAgentRows(here, AGENT, go);
  unpackAgentRows(there, AGENT, go, options);
  insert(there, "projection_agents", {
    agent_id: AGENT,
    thread_id: THREAD,
    model: "m",
    updated_at: TIME,
    sort_order: 0,
    agent_json: JSON.stringify({ id: AGENT }),
    last_event_sequence: 0,
  });
  here.exec("DELETE FROM projection_deliveries; DELETE FROM projection_threads; DELETE FROM projection_agent_memories");
  expect(databaseRows(here.prepare("SELECT 1 FROM projection_attachments").all())).toHaveLength(1);
  there.exec("UPDATE projection_attachments SET created_at = 'later'");
  const back = join(root, "back.db");
  packAgentRows(there, AGENT, back);
  unpackAgentRows(here, AGENT, back, options);
  expect(column(here, "SELECT created_at FROM projection_attachments", "created_at")).toBe("later");
});
