import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { afterEach, beforeEach, expect, it } from "vitest";
import { registerDatabaseFunctions } from "../database/database-functions";
import { prepareLearningDatabase } from "../learning/learning-database";
import { MarionDatabase } from "../marion-database";
import { LATEST_SCHEMA_VERSION, migrateMarionDatabase } from "../marion-database-schema";
import { packLearningRows, unpackLearningRows } from "./agent-learning-rows";
import { agentRowCounts, packAgentRows, restoreHomeRows, unpackAgentRows } from "./agent-rows";
import { addBot, insert, TIME } from "./agent-rows-fixture";
import { upgradePackedRows } from "./agent-rows-upgrade";

const AGENT = "agent-one";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "marion-move-upgrade-"));
});

afterEach(() => rm(root, { recursive: true, force: true }));

function olderDatabase(version: number): DatabaseSync {
  const db = new DatabaseSync(join(root, `old-${version}.db`));
  registerDatabaseFunctions(db);
  migrateMarionDatabase(db, { throughVersion: version });
  return db;
}

async function newDatabase(): Promise<DatabaseSync> {
  const database = new MarionDatabase(join(root, "new"));
  await Effect.runPromise(database.initialize());
  return database.connection;
}

function addRoutine(db: DatabaseSync): void {
  insert(db, "projection_agent_routines", {
    routine_id: "routine",
    agent_id: AGENT,
    name: "Morning",
    instruction: "Do it",
    active: 1,
    timezone: "UTC",
    created_at: TIME,
    updated_at: TIME,
    last_event_sequence: 0,
  });
  insert(db, "projection_routine_webhooks", {
    routine_id: "routine",
    route_id: "route",
    filters_json: "[]",
    secret_ciphertext: "sealed",
    url: "https://relay.invalid/route",
    created_at: TIME,
    updated_at: TIME,
    last_event_sequence: 0,
  });
}

it.each([1, 2, 3])("restores a copy that is %i database versions older", async (steps) => {
  const old = olderDatabase(LATEST_SCHEMA_VERSION - steps);
  addBot(old, AGENT, `marion-thread-${AGENT}`, "/mac");
  const pack = join(root, "pack.db");
  const packed = packAgentRows(old, AGENT, pack, LATEST_SCHEMA_VERSION - steps);
  const learning = prepareLearningDatabase(new DatabaseSync(":memory:"));
  insert(learning, "learning_review_state", { agent_id: AGENT, last_review_at: 5 });
  packLearningRows(learning, AGENT, pack);
  await upgradePackedRows(pack, AGENT);
  const target = await newDatabase();
  const adopted: string[] = [];
  unpackAgentRows(target, AGENT, pack, { paths: [], adopt: ({ agentJson }) => adopted.push(agentJson) });
  expect(adopted).toHaveLength(1);
  const arrived = agentRowCounts(target, AGENT);
  for (const name of ["projection_thread_messages", "projection_agent_memories", "projection_mailbox_messages"])
    expect(arrived[name], name).toBe(packed[name]);
  const learned = prepareLearningDatabase(new DatabaseSync(":memory:"));
  unpackLearningRows(learned, AGENT, pack);
  expect(learned.prepare("SELECT last_review_at AS at FROM learning_review_state").get()).toEqual({ at: 5 });
});

it("gives a bot that comes home its webhook address again", async () => {
  const db = await newDatabase();
  addBot(db, AGENT, `marion-thread-${AGENT}`, "/mac");
  addRoutine(db);
  const pack = join(root, "home.db");
  packAgentRows(db, AGENT, pack);
  db.exec("DELETE FROM projection_routine_webhooks");
  insert(db, "projection_webhook_route_revocations", { route_id: "route", created_at: TIME });
  expect(restoreHomeRows(db, pack)).toEqual([]);
  expect(db.prepare("SELECT route_id, secret_ciphertext, url FROM projection_routine_webhooks").all()).toEqual([
    { route_id: "route", secret_ciphertext: "sealed", url: null },
  ]);
  expect(db.prepare("SELECT * FROM projection_webhook_route_revocations").all()).toEqual([]);
});
