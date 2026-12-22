import type { DatabaseSync } from "node:sqlite";
import type { MarionMigration } from "./migration";
import { type DynamicRecord, isDynamicRecord, isString } from "./runtime-values";

const DATE_GLOB = "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]";
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

export const V79_PAYMENT_PLAN_ON_COLUMN_SQL = `ALTER TABLE crm_payments ADD COLUMN plan_on TEXT
  CHECK(plan_on IS NULL OR plan_on GLOB '${DATE_GLOB}')`;

export const V79_PLAN_SKIPPED_ON_COLUMN_SQL = `ALTER TABLE crm_plans ADD COLUMN skipped_on TEXT
  CHECK(skipped_on IS NULL OR skipped_on GLOB '${DATE_GLOB}')`;

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  return db
    .prepare("SELECT name FROM pragma_table_info(?)")
    .all(table)
    .some((row) => row.name === column);
}

function parsedDetails(json: unknown): DynamicRecord {
  if (!isString(json)) return {};
  try {
    const value = JSON.parse(json);
    return isDynamicRecord(value) ? value : {};
  } catch {
    return {};
  }
}

function numberKey(value: unknown): string | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : null;
}

function planDatesFromHistory(db: DatabaseSync): (paymentNumber: string) => string | null {
  const dates = new Map<string, string>();
  const splitFrom = new Map<string, string>();
  const rows = db
    .prepare(
      "SELECT kind, details_json FROM crm_activity WHERE kind IN ('plan-created', 'payment-created', 'payment-split')",
    )
    .iterate();
  for (const row of rows) {
    const details = parsedDetails(row.details_json);
    if (row.kind === "payment-split") {
      const original = numberKey(details.number);
      if (original === null || !isString(details.numbers)) continue;
      for (const part of details.numbers.split(", ")) if (part !== original) splitFrom.set(part, original);
      continue;
    }
    const planCreated = row.kind === "plan-created";
    const payment = numberKey(planCreated ? details.payment : details.number);
    const date = planCreated ? details.startsOn : details.dueOn;
    if (payment !== null && isString(date) && DATE.test(date)) dates.set(payment, date);
  }
  return (paymentNumber) => {
    const seen = new Set<string>();
    let current: string | undefined = paymentNumber;
    while (current !== undefined && !seen.has(current)) {
      const date = dates.get(current);
      if (date !== undefined) return date;
      seen.add(current);
      current = splitFrom.get(current);
    }
    return null;
  };
}

function addPlanDates(db: DatabaseSync): void {
  if (!hasColumn(db, "crm_payments", "plan_on")) db.exec(V79_PAYMENT_PLAN_ON_COLUMN_SQL);
  if (!hasColumn(db, "crm_plans", "skipped_on")) db.exec(V79_PLAN_SKIPPED_ON_COLUMN_SQL);
  const payments = db
    .prepare(
      `SELECT payment_id, number FROM crm_payments
       WHERE plan_id IS NOT NULL AND source_ref IS NULL AND plan_on IS NULL`,
    )
    .all();
  if (payments.length === 0) return;
  const planDate = planDatesFromHistory(db);
  const update = db.prepare("UPDATE crm_payments SET plan_on = ? WHERE payment_id = ?");
  for (const payment of payments) {
    const date = planDate(String(payment.number));
    if (date !== null && isString(payment.payment_id)) update.run(date, payment.payment_id);
  }
}

export const migration: MarionMigration = {
  version: 79,
  name: "crm-plan-dates",
  up: addPlanDates,
};
