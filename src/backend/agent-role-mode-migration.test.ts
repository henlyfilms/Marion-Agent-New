// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { classifiedAgentRoleMode } from "./agent-role-mode-default";
import { migrateMarionDatabase } from "./marion-database-schema";
import { migration } from "./migrations/0075-agent-role-mode";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const APPLIED_AT = "2026-12-14T09:00:00.000Z";

function databaseAt(version: number): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec(`CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
    CREATE TEMP TRIGGER stop_at_version BEFORE INSERT ON schema_migrations WHEN new.version > ${version}
    BEGIN SELECT RAISE(ABORT, 'fixture stop'); END;`);
  expect(() => migrateMarionDatabase(db)).toThrow(`migration to version ${version + 1} failed`);
  db.exec("DROP TRIGGER stop_at_version");
  return db;
}

interface Profile {
  readonly name?: unknown;
  readonly title?: unknown;
  readonly description?: unknown;
}

const CLASSIFICATION: readonly (readonly [string, Profile, "reporter" | "builder_reporter"])[] = [
  ["katie", { name: "Katie", title: "", description: "" }, "reporter"],
  ["megan-spaced", { name: "  mEGAN ", title: "", description: "" }, "reporter"],
  ["megan-engineer", { name: "Megan", title: "Lead Engineer", description: "" }, "reporter"],
  ["katherine", { name: "Katherine", title: "", description: "" }, "builder_reporter"],
  ["team-lead", { name: "Ada", title: "Team Lead", description: "" }, "reporter"],
  ["coordinator", { name: "Ada", title: "Project coordinator", description: "" }, "reporter"],
  ["scribe", { name: "Ada", title: "SCRIBE", description: "" }, "reporter"],
  ["reporter", { name: "Ada", title: "Reporter", description: "" }, "reporter"],
  ["lead-engineer", { name: "Ada", title: "Lead Engineer", description: "" }, "builder_reporter"],
  ["lead-developer", { name: "Ada", title: "Lead Developer", description: "" }, "builder_reporter"],
  ["lead-builder", { name: "Ada", title: "Lead Builder", description: "" }, "builder_reporter"],
  ["coding-coordinator", { name: "Ada", title: "Coding coordinator", description: "" }, "builder_reporter"],
  ["misleading", { name: "Ada", title: "Misleading", description: "" }, "builder_reporter"],
  ["builder", { name: "Ada", title: "Builder", description: "" }, "builder_reporter"],
  ["designer", { name: "Ada", title: "Designer", description: "Makes the art." }, "builder_reporter"],
  [
    "pure-coordinator",
    { name: "Ada", title: "Research", description: "Pure coordinator. Sends the work to Builders." },
    "reporter",
  ],
  ["purely-a-team-lead", { name: "Ada", title: "", description: "She is purely a team lead." }, "reporter"],
  ["scribe-only", { name: "Ada", title: "Helper", description: "Scribe only: keeps the notes." }, "reporter"],
  ["lead-in-text", { name: "Ada", title: "", description: "Takes the lead on builds." }, "builder_reporter"],
  [
    "coder-pure-coordinator",
    { name: "Ada", title: "Lead Coder", description: "Pure coordinator." },
    "builder_reporter",
  ],
  ["no-text", {}, "builder_reporter"],
  ["odd-types", { name: 7, title: ["Lead"], description: null }, "builder_reporter"],
];

const fullProfile = {
  id: "agent-full",
  name: "Ada",
  title: "Builder",
  description: 'Line one.\nLine "two" with é and \\ slash.',
  notifications: true,
  provider: "claude",
  model: "claude-opus-5-5",
  reasoningEffort: "medium",
  access: "full",
  additionalFolders: ["/Users/owner/Projects/one", "/Users/owner/Projects/two"],
  computerUse: false,
  builderLocation: "cloud",
  privateChat: true,
  taskLimit: 3,
  backupModels: { automatic: true, order: [{ provider: "codex", model: "gpt-6.2-sol" }] },
  sessionSettingOverrides: { claude: { thinking: 1.5 } },
  threadId: "thread-full",
  workspacePath: "/Users/owner/Marion/agents/agent-full",
  preview: "",
  updatedAt: "2026-12-01T10:00:00.000Z",
  avatarSeed: "agent-full",
  avatarHue: null,
  avatarUrl: null,
  futureField: { kept: [1, 2, { deep: true }] },
};

const HAND_WRITTEN_JSON =
  '{ "id" : "agent-hand",\n  "name":"Katie", "title":"Coordinator", "ratio": 1.0, "big": 1e3, "text":"\\u00e9\\/", "nested": { "a": [ 1, 2 ] } }\n';
const KEPT_BUILDER_JSON = JSON.stringify({ id: "agent-kept", name: "Katie", title: "Lead", roleMode: "builder" });
const KEPT_REPORTER_JSON = '{"roleMode":"reporter", "id":"agent-kept-reporter", "name":"Ada", "title":"Builder"}';
const invalidRoleProfile = { id: "agent-invalid-role", name: "Megan", roleMode: "admin", title: "Builder", extra: 1 };
const EMPTY_JSON = "{}";
const ARRAY_JSON = '["roleMode"]';
const TEXT_JSON = '"Katie"';

interface Fixture {
  readonly id: string;
  readonly json: string;
}

const fixtures: readonly Fixture[] = [
  { id: "agent-full", json: JSON.stringify(fullProfile) },
  { id: "agent-hand", json: HAND_WRITTEN_JSON },
  { id: "agent-kept", json: KEPT_BUILDER_JSON },
  { id: "agent-kept-reporter", json: KEPT_REPORTER_JSON },
  { id: "agent-invalid-role", json: JSON.stringify(invalidRoleProfile) },
  { id: "agent-empty", json: EMPTY_JSON },
  { id: "agent-array", json: ARRAY_JSON },
  { id: "agent-text", json: TEXT_JSON },
  ...CLASSIFICATION.map(([id, profile]) => ({ id: `table-${id}`, json: JSON.stringify({ id, ...profile }) })),
];

function seed(db: DatabaseSync, rows: readonly Fixture[] = fixtures): void {
  const insert = db.prepare(
    `INSERT INTO projection_agents (agent_id, thread_id, model, updated_at, sort_order, agent_json, last_event_sequence)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const [index, row] of rows.entries())
    insert.run(row.id, `thread-${row.id}`, `model-${index}`, "2026-12-01T10:00:00.000Z", index, row.json, index + 1);
}

function rows(db: DatabaseSync) {
  return db
    .prepare(
      `SELECT agent_id, thread_id, model, updated_at, sort_order, agent_json, last_event_sequence
       FROM projection_agents ORDER BY sort_order`,
    )
    .all()
    .map((row) => ({ ...row }));
}

function jsonOf(db: DatabaseSync): Map<string, string> {
  return new Map(rows(db).map((row) => [String(row.agent_id), String(row.agent_json)]));
}

function appended(json: string, roleMode: string): string {
  return `${json.slice(0, -1)},"roleMode":"${roleMode}"}`;
}

function expectMigrated(db: DatabaseSync): void {
  const after = jsonOf(db);
  expect([...after.keys()]).toEqual(fixtures.map((fixture) => fixture.id));
  expect(after.get("agent-full")).toBe(appended(JSON.stringify(fullProfile), "builder_reporter"));
  expect(after.get("agent-hand")).toBe(
    `${HAND_WRITTEN_JSON.slice(0, HAND_WRITTEN_JSON.lastIndexOf("}"))},"roleMode":"reporter"}\n`,
  );
  expect(after.get("agent-kept")).toBe(KEPT_BUILDER_JSON);
  expect(after.get("agent-kept-reporter")).toBe(KEPT_REPORTER_JSON);
  expect(after.get("agent-invalid-role")).toBe(JSON.stringify({ ...invalidRoleProfile, roleMode: "reporter" }));
  expect(after.get("agent-empty")).toBe('{"roleMode":"builder_reporter"}');
  expect(after.get("agent-array")).toBe(ARRAY_JSON);
  expect(after.get("agent-text")).toBe(TEXT_JSON);
  for (const [id, profile, roleMode] of CLASSIFICATION)
    expect(after.get(`table-${id}`), id).toBe(appended(JSON.stringify({ id, ...profile }), roleMode));
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({ version: 79 });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
}

describe("agent role mode migration", () => {
  it("gives each agent without a role its role and changes no other byte", () => {
    const db = databaseAt(74);
    seed(db);
    const before = rows(db);
    migrateMarionDatabase(db, { appliedAt: APPLIED_AT });
    expectMigrated(db);
    expect(rows(db).map(({ agent_json: _json, ...columns }) => columns)).toEqual(
      before.map(({ agent_json: _json, ...columns }) => columns),
    );
    for (const row of rows(db)) {
      const original = before.find((candidate) => candidate.agent_id === row.agent_id);
      const parsed = JSON.parse(String(row.agent_json));
      const source = JSON.parse(String(original?.agent_json));
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        expect(parsed).toEqual(source);
        continue;
      }
      const { roleMode: _after, ...kept } = parsed;
      const { roleMode: _before, ...sourceKept } = source;
      expect(kept, String(row.agent_id)).toEqual(sourceKept);
      expect(Object.keys(kept)).toEqual(Object.keys(sourceKept));
    }
  });

  it("changes nothing when it runs again", () => {
    const db = databaseAt(74);
    seed(db);
    migrateMarionDatabase(db, { appliedAt: APPLIED_AT });
    const once = rows(db);
    migrateMarionDatabase(db, { appliedAt: "2026-12-15T09:00:00.000Z" });
    expect(rows(db)).toEqual(once);
    migration.up(db, "2026-12-16T09:00:00.000Z");
    expect(rows(db)).toEqual(once);
  });

  it("rolls back after a failure, then retries", () => {
    const db = databaseAt(74);
    seed(db);
    const before = rows(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations WHEN new.version = 75
      BEGIN SELECT RAISE(ABORT, 'late failure'); END;`);
    expect(() => migrateMarionDatabase(db, { appliedAt: APPLIED_AT })).toThrow("migration to version 75 failed");
    expect(rows(db)).toEqual(before);
    db.exec("DROP TRIGGER fail_marker");
    migrateMarionDatabase(db, { appliedAt: APPLIED_AT });
    expectMigrated(db);
  });

  it("keeps a row that is not valid JSON and still migrates the other rows", () => {
    const db = databaseAt(74);
    const broken = '{"id":"agent-broken","name":"Katie"';
    db.exec("PRAGMA ignore_check_constraints = ON");
    seed(db, [
      { id: "agent-broken", json: broken },
      { id: "agent-good", json: JSON.stringify({ id: "agent-good", name: "Ada" }) },
    ]);
    db.exec("PRAGMA ignore_check_constraints = OFF");
    migration.up(db, APPLIED_AT);
    expect(jsonOf(db)).toEqual(
      new Map([
        ["agent-broken", broken],
        ["agent-good", '{"id":"agent-good","name":"Ada","roleMode":"builder_reporter"}'],
      ]),
    );
  });

  it("uses the same rule as the store repair", () => {
    for (const [id, profile, roleMode] of CLASSIFICATION) {
      if (typeof profile.name !== "string" || typeof profile.title !== "string") continue;
      if (typeof profile.description !== "string") continue;
      expect(
        classifiedAgentRoleMode({ name: profile.name, title: profile.title, description: profile.description }),
        id,
      ).toBe(roleMode);
    }
  });
});
