import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { CrmActor, CrmEvery } from "@marion/contracts/ipc";
import { CrmStore } from "../src/backend/crm/crm-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MarionDatabase } from "../src/backend/marion-database";

const OUT = resolve(import.meta.dirname, "../.marion-build/crm-plans-e2e");
const OWNER: CrmActor = { kind: "person", id: null, name: "Owner" };
const root = await mkdtemp(join(tmpdir(), "marion-crm-plans-"));
const database = new MarionDatabase(join(root, "data"));
const report: { passed: boolean; checkedAt?: string; steps: { name: string; detail: unknown }[]; error?: string } = {
  passed: false,
  steps: [],
};

function plan(crm: CrmStore, startsOn: string, every: CrmEvery = "month") {
  const customerId = crm.apply({ kind: "customer-create", customer: { name: "Acme", currency: "EUR" } }, OWNER);
  assert.ok(customerId.ok && customerId.id);
  const customer = customerId.id;
  const created = crm.apply(
    { kind: "plan-create", plan: { customerId: customer, name: "Retainer", amountMinor: 10_000, every, startsOn } },
    OWNER,
  );
  assert.ok(created.ok && created.id);
  const planId = created.id;
  const open = () => crm.payments({ state: "open", customerId: customer }).payments;
  const first = () => open()[0] ?? assert.fail("The plan has no open payment.");
  return {
    dates: () => open().map((payment) => payment.dueOn),
    pay: () => crm.apply({ kind: "payment-paid", paymentIds: [first().id], paidAt: "2027-01-05T09:00:00.000Z" }, OWNER),
    payAll: () => {
      for (const payment of open())
        crm.apply({ kind: "payment-paid", paymentIds: [payment.id], paidAt: "2027-01-05T09:00:00.000Z" }, OWNER);
    },
    unpay: () => {
      const paid = crm.payments({ state: "paid", customerId: customer }).payments[0] ?? assert.fail("Nothing is paid.");
      crm.apply({ kind: "payment-paid", paymentIds: [paid.id], paidAt: null }, OWNER);
    },
    move: (dueOn: string) => crm.apply({ kind: "payment-update", paymentId: first().id, patch: { dueOn } }, OWNER),
    split: (dates: readonly string[]) =>
      crm.apply(
        {
          kind: "payment-split",
          paymentId: first().id,
          parts: dates.map((dueOn, index) => ({
            amountMinor: index === 0 ? 10_000 - 100 * (dates.length - 1) : 100,
            dueOn,
          })),
        },
        OWNER,
      ),
    skip: () => crm.apply({ kind: "payment-delete", paymentId: first().id }, OWNER),
    repeat: (next: CrmEvery) => crm.apply({ kind: "plan-update", planId, patch: { every: next } }, OWNER),
    end: (endsOn: string) => crm.apply({ kind: "plan-end", planId, endsOn }, OWNER),
  };
}

try {
  await runCauseEffect(database.initialize());
  const crm = new CrmStore({ database, now: () => new Date("2027-01-05T12:00:00Z") });
  const step = (name: string, run: () => unknown) => {
    report.steps.push({ name, detail: run() ?? "passed" });
  };

  step("a split payment does not skip the next months", () => {
    const retainer = plan(crm, "2027-01-01");
    retainer.split(["2027-01-01", "2027-01-31", "2027-03-02"]);
    retainer.payAll();
    assert.deepEqual(retainer.dates(), ["2027-02-01"]);
    retainer.split(["2027-02-01", "2027-03-03"]);
    retainer.payAll();
    assert.deepEqual(retainer.dates(), ["2027-03-01"]);
  });

  step("a moved payment keeps its month", () => {
    const later = plan(crm, "2027-01-01");
    later.move("2027-02-03");
    later.pay();
    assert.deepEqual(later.dates(), ["2027-02-01"]);
    later.move("2027-01-30");
    later.move("2027-01-29");
    later.pay();
    assert.deepEqual(later.dates(), ["2027-03-01"]);
  });

  step("a payment that is paid twice adds one next payment", () => {
    const retainer = plan(crm, "2027-01-31");
    retainer.pay();
    assert.deepEqual(retainer.dates(), ["2027-02-28"]);
    retainer.unpay();
    retainer.pay();
    assert.deepEqual(retainer.dates(), ["2027-02-28"]);
    retainer.pay();
    assert.deepEqual(retainer.dates(), ["2027-03-31"]);
  });

  step("a deleted payment is skipped and the plan goes on", () => {
    const retainer = plan(crm, "2027-01-01");
    retainer.skip();
    assert.deepEqual(retainer.dates(), ["2027-02-01"]);
    retainer.pay();
    retainer.skip();
    assert.deepEqual(retainer.dates(), ["2027-04-01"]);
    const quarterly = plan(crm, "2027-01-01", "quarter");
    quarterly.move("2027-05-20");
    quarterly.skip();
    assert.deepEqual(quarterly.dates(), ["2027-04-01"]);
    const once = plan(crm, "2027-01-01", "once");
    once.skip();
    assert.deepEqual(once.dates(), []);
  });

  step("a deleted part of a split leaves the other parts", () => {
    const retainer = plan(crm, "2027-01-01");
    retainer.split(["2027-01-01", "2027-01-31"]);
    retainer.skip();
    assert.deepEqual(retainer.dates(), ["2027-01-31"]);
    retainer.skip();
    assert.deepEqual(retainer.dates(), ["2027-02-01"]);
  });

  step("a later end date adds the next payment", () => {
    const retainer = plan(crm, "2027-01-01");
    retainer.end("2027-01-31");
    retainer.pay();
    assert.deepEqual(retainer.dates(), []);
    retainer.end("2027-01-31");
    assert.deepEqual(retainer.dates(), []);
    retainer.end("2027-12-31");
    assert.deepEqual(retainer.dates(), ["2027-02-01"]);
    retainer.end("2028-12-31");
    assert.deepEqual(retainer.dates(), ["2027-02-01"]);
    retainer.end("2027-01-31");
    assert.deepEqual(retainer.dates(), []);
    retainer.end("2027-03-15");
    retainer.skip();
    assert.deepEqual(retainer.dates(), ["2027-03-01"]);
    retainer.skip();
    assert.deepEqual(retainer.dates(), []);
    retainer.end("2027-12-31");
    assert.deepEqual(retainer.dates(), ["2027-04-01"]);
  });

  step("the end of a plan keeps the bills of its months", () => {
    const moved = plan(crm, "2027-01-01");
    moved.pay();
    moved.move("2027-03-05");
    moved.end("2027-02-28");
    assert.deepEqual(moved.dates(), ["2027-03-05"]);
    const split = plan(crm, "2027-01-01");
    split.split(["2027-01-01", "2027-02-10"]);
    split.pay();
    split.end("2027-01-31");
    assert.deepEqual(split.dates(), ["2027-02-10"]);
    const early = plan(crm, "2027-01-01");
    early.pay();
    early.move("2027-01-28");
    early.end("2027-01-31");
    assert.deepEqual(early.dates(), []);
  });

  step("a plan that was paid once goes on when it changes to monthly", () => {
    const once = plan(crm, "2027-01-01", "once");
    once.pay();
    assert.deepEqual(once.dates(), []);
    once.repeat("month");
    assert.deepEqual(once.dates(), ["2027-02-01"]);
  });

  report.passed = true;
} catch (error) {
  report.error = error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.exitCode = 1;
} finally {
  database.close();
  await rm(root, { recursive: true, force: true });
  report.checkedAt = new Date().toISOString();
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.passed ? "PASS" : "FAIL"} ${join(OUT, "report.json")}\n`);
  if (report.error) process.stdout.write(`${report.error}\n`);
}
