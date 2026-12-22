// @vitest-environment node
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, migrateMarionDatabase, NewerDatabaseError } from "./marion-database-schema";
import { migration as planDatesMigration } from "./migrations/0079-crm-plan-dates";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const CRM_VERSION = 63;
const PREVIOUS = planDatesMigration.version - 1;
const CRM_SOURCES = Array.from({ length: PREVIOUS - CRM_VERSION + 1 }, (_, index) => CRM_VERSION + index);
const NOW = "2027-01-05T10:00:00.000Z";
const CUSTOMER = "a".repeat(32);
const PLAN = "b".repeat(32);
const STRIPE_PLAN = "c".repeat(32);

function databaseAt(version: number): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  db.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
  migrateUpTo(db, version);
  return db;
}

function migrateUpTo(db: DatabaseSync, version: number): void {
  db.exec(`CREATE TEMP TRIGGER stop_at_version BEFORE INSERT ON schema_migrations WHEN new.version > ${version}
    BEGIN SELECT RAISE(ABORT, 'fixture stop'); END;`);
  expect(() => migrateMarionDatabase(db)).toThrow(`migration to version ${version + 1} failed`);
  db.exec("DROP TRIGGER stop_at_version");
}

function migrateToPlanDates(db: DatabaseSync): void {
  if (LATEST_SCHEMA_VERSION > planDatesMigration.version) migrateUpTo(db, planDatesMigration.version);
  else migrateMarionDatabase(db);
}

interface PaymentFixture {
  number: number;
  dueOn: string;
  planId: string | null;
  paid?: boolean;
  sourceRef?: string;
}

const PAYMENTS: readonly PaymentFixture[] = [
  { number: 1, dueOn: "2027-02-03", planId: PLAN, paid: true },
  { number: 2, dueOn: "2027-02-01", planId: PLAN },
  { number: 3, dueOn: "2027-03-03", planId: PLAN },
  { number: 4, dueOn: "2027-04-02", planId: PLAN },
  { number: 5, dueOn: "2027-01-20", planId: null },
  { number: 6, dueOn: "2027-06-01", planId: PLAN },
  { number: 7, dueOn: "2027-01-09", planId: STRIPE_PLAN, sourceRef: "stripe:in_1" },
];

const HISTORY: readonly [string, unknown][] = [
  ["plan-created", { plan: "Retainer 界", startsOn: "2027-01-01", payment: 1 }],
  ["payment-changed", { number: 1, field: "dueOn", from: "2027-01-01", to: "2027-02-03" }],
  ["payment-created", { number: 2, dueOn: "2027-02-01" }],
  ["payment-split", { number: 2, parts: 2, numbers: "2, 3" }],
  ["payment-split", { number: 3, parts: 2, numbers: "3, 4" }],
  ["payment-created", { number: 5, dueOn: "2027-01-10" }],
  ["payment-created", { number: 7, dueOn: "2027-01-08" }],
  ["payment-created", { number: "6", dueOn: 20270601 }],
  ["payment-created", ["not an object"]],
];

function paymentId(number: number): string {
  return String(number).padStart(32, "0");
}

function seed(db: DatabaseSync): void {
  db.prepare(
    `INSERT INTO crm_customers (customer_id, number, name, status_id, currency, created_at, updated_at)
     VALUES (?, 1, 'Acme 界', 'customer', 'EUR', ?, ?)`,
  ).run(CUSTOMER, NOW, NOW);
  const plan = db.prepare(
    `INSERT INTO crm_plans (plan_id, customer_id, name, amount_minor, every, starts_on, source_ref, created_at, updated_at)
     VALUES (?, ?, 'Retainer 界', 10000, 'month', '2027-01-01', ?, ?, ?)`,
  );
  plan.run(PLAN, CUSTOMER, null, NOW, NOW);
  plan.run(STRIPE_PLAN, CUSTOMER, "stripe:sub_1", NOW, NOW);
  const payment = db.prepare(
    `INSERT INTO crm_payments (payment_id, number, customer_id, plan_id, label, amount_minor, due_on, paid_at,
       source_ref, created_at, updated_at) VALUES (?, ?, ?, ?, 'Retainer 界', 10000, ?, ?, ?, ?, ?)`,
  );
  for (const row of PAYMENTS)
    payment.run(
      paymentId(row.number),
      row.number,
      CUSTOMER,
      row.planId,
      row.dueOn,
      row.paid ? NOW : null,
      row.sourceRef ?? null,
      NOW,
      NOW,
    );
  const activity = db.prepare(
    `INSERT INTO crm_activity (activity_id, customer_id, actor_kind, kind, details_json, created_at)
     VALUES (?, ?, 'person', ?, ?, ?)`,
  );
  for (const [index, [kind, details]] of HISTORY.entries())
    activity.run(paymentId(index), CUSTOMER, kind, JSON.stringify(details), NOW);
}

type Contents = Record<string, Record<string, SQLOutputValue>[]>;

function contents(db: DatabaseSync): Contents {
  const tables = db
    .prepare(
      `SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'
       AND name <> 'schema_migrations' AND name NOT LIKE 'agent_memory_search%' ORDER BY name`,
    )
    .all()
    .map((row) => String(row.name));
  return Object.fromEntries(tables.map((table) => [table, db.prepare(`SELECT * FROM "${table}"`).all()]));
}

const PLAN_DATES: Readonly<Record<number, string>> = {
  1: "2027-01-01",
  2: "2027-02-01",
  3: "2027-02-01",
  4: "2027-02-01",
};

function withPlanDates(before: Contents): Contents {
  return {
    ...before,
    crm_payments: (before.crm_payments ?? []).map((row) => ({
      ...row,
      plan_on: PLAN_DATES[Number(row.number)] ?? null,
    })),
    crm_plans: (before.crm_plans ?? []).map((row) => ({ ...row, skipped_on: null })),
  };
}

function expectHealthy(db: DatabaseSync): void {
  expect(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({
    version: planDatesMigration.version,
  });
  expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
  expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
}

describe("CRM plan dates migration", () => {
  it.each(CRM_SOURCES)("keeps every row from schema %i and takes the plan dates from the history", (version) => {
    const db = databaseAt(version);
    seed(db);
    if (version < PREVIOUS) migrateUpTo(db, PREVIOUS);
    const before = contents(db);
    migrateToPlanDates(db);
    expect(contents(db)).toEqual(withPlanDates(before));
    expectHealthy(db);
  });

  it("changes nothing in a CRM without payments", () => {
    const db = databaseAt(PREVIOUS);
    const before = contents(db);
    migrateToPlanDates(db);
    expect(contents(db)).toEqual(before);
    expectHealthy(db);
  });

  it("rolls back the columns, the dates and the marker after a late failure, then retries", () => {
    const db = databaseAt(PREVIOUS);
    seed(db);
    const before = contents(db);
    db.exec(`CREATE TEMP TRIGGER fail_marker BEFORE INSERT ON schema_migrations
      WHEN new.version=${planDatesMigration.version} BEGIN SELECT RAISE(ABORT, 'late failure'); END;`);
    expect(() => migrateMarionDatabase(db)).toThrow(`migration to version ${planDatesMigration.version} failed`);
    expect(contents(db)).toEqual(before);
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.exec("DROP TRIGGER fail_marker");
    migrateToPlanDates(db);
    expect(contents(db)).toEqual(withPlanDates(before));
    expectHealthy(db);
  });

  it("keeps a plan date that it finds and changes nothing on a second start", () => {
    const db = databaseAt(PREVIOUS);
    seed(db);
    migrateToPlanDates(db);
    db.prepare("UPDATE crm_payments SET plan_on = '2027-05-01' WHERE number = 1").run();
    const before = contents(db);
    migrateMarionDatabase(db);
    db.exec(`DELETE FROM schema_migrations WHERE version = ${planDatesMigration.version}`);
    migrateToPlanDates(db);
    expect(contents(db)).toEqual(before);
  });

  it("rejects newer and incomplete migration histories without a change", () => {
    const db = databaseAt(PREVIOUS);
    seed(db);
    const before = contents(db);
    db.exec(`INSERT INTO schema_migrations VALUES(${LATEST_SCHEMA_VERSION + 1}, 'now')`);
    expect(() => migrateMarionDatabase(db)).toThrow(NewerDatabaseError);
    db.exec(`DELETE FROM schema_migrations WHERE version IN (${LATEST_SCHEMA_VERSION + 1}, 70)`);
    expect(() => migrateMarionDatabase(db)).toThrow();
    expect(contents(db)).toEqual(before);
  });

  it("refuses a plan date that is not a date", () => {
    const db = databaseAt(PREVIOUS);
    seed(db);
    migrateToPlanDates(db);
    expect(() => db.exec("UPDATE crm_payments SET plan_on = 'soon'")).toThrow("CHECK constraint failed");
    expect(() => db.exec("UPDATE crm_plans SET skipped_on = ''")).toThrow("CHECK constraint failed");
  });
});
