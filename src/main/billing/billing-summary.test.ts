import { addBillingMonths, type BillingPayment, billingPeriodAt } from "@marion/contracts/ipc";
import { expect, it } from "vitest";
import { type BillingFile, emptyBillingFile, type SavedPayment } from "./billing-store";
import { billingPayments, billingPlan, currentPeriod, withMovedDate, withPeriod } from "./billing-summary";

const PLANS = [
  { name: "Pro", priceUsd: 20 },
  { name: "Max 5x", priceUsd: 100 },
  { name: "Max 20x", priceUsd: 200 },
];

function randomNumbers(seed: number) {
  let state = seed;
  return (from: number, to: number) => {
    state = (state * 1_103_515_245 + 12_345) & 0x7fffffff;
    return from + Math.floor((state / 0x7fffffff) * (to - from + 1) * 0.999999);
  };
}

function day(index: number): string {
  return new Date(Date.UTC(2026, 0, 1 + index)).toISOString().slice(0, 10);
}

function movedDay(date: string, days: number): string {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}

function readPlan(file: BillingFile, today: string): BillingFile {
  const period = currentPeriod(billingPlan(file, "claude", "ready", today, null), today);
  return period ? withPeriod(file, period) : file;
}

function openCharges(file: BillingFile, today: string): BillingPayment[] {
  return billingPayments(file, today).filter((payment) => payment.state !== "confirmed");
}

it("counts each billing period one time for any date, gap in the reads and pasted history", () => {
  const pick = randomNumbers(11);
  for (let run = 0; run < 1_500; run += 1) {
    const plan = PLANS[pick(0, 2)] ?? { name: "Pro", priceUsd: 20 };
    const firstDate = day(pick(0, 200));
    const reading = {
      ...plan,
      readAt: "2026-01-01T00:00:00Z",
      interval: "month" as const,
      firstDate,
      periodStart: null,
      nextDate: null,
      exact: false,
      renews: true,
    };
    let file: BillingFile = { ...emptyBillingFile(), readings: { claude: reading } };
    const installed = pick(200, 240);
    const end = installed + pick(1, 260);
    let today = day(installed);
    for (let at = installed; at <= end; at += pick(0, 19) === 0 ? pick(20, 80) : pick(1, 4)) {
      today = day(at);
      file = readPlan(file, today);
    }
    const about = `first ${firstDate}, installed ${day(installed)}, today ${today}`;
    const charges: string[] = [];
    for (let count = 0; addBillingMonths(firstDate, count) <= today; count += 1)
      charges.push(addBillingMonths(firstDate, count));
    expect(
      openCharges(file, today)
        .map((payment) => payment.date)
        .toReversed(),
      about,
    ).toEqual(charges);

    const shift = pick(-1, 1);
    const paid = charges
      .map(
        (date, index): SavedPayment => ({
          id: `paid-${index}`,
          service: "claude",
          date: movedDay(date, shift),
          amountUsd: plan.priceUsd * 1.0625,
          note: "",
          source: "pasted",
        }),
      )
      .filter((payment) => payment.date <= today);
    const extra: SavedPayment = {
      id: "extra",
      service: "claude",
      date: today,
      amountUsd: 5,
      note: "",
      source: "typed",
    };
    expect(openCharges({ ...file, payments: [extra, ...paid] }, today).length, about).toBeLessThanOrEqual(
      charges.length - paid.length,
    );
    const missing = pick(0, paid.length - 1);
    const others = paid.filter((_, index) => index !== missing);
    expect(openCharges({ ...file, payments: others }, today), about).toHaveLength(charges.length - others.length);

    const anchor = `${today.slice(0, 8)}${String(pick(1, 28)).padStart(2, "0")}`;
    const choice = {
      name: null,
      priceUsd: null,
      nextDate: billingPeriodAt(anchor, "month", today).next,
      interval: "month" as const,
      forPlan: plan.name,
      since: firstDate,
      savedOn: null,
      before: [],
    };
    const chosen: BillingFile = { ...file, choices: { claude: choice } };
    const period = currentPeriod(billingPlan(chosen, "claude", "ready", today, null), today);
    const moved = readPlan(period ? withMovedDate(chosen, period) : chosen, today);
    expect(Math.abs(openCharges(moved, today).length - charges.length), `${about}, moved to ${anchor}`).toBeLessThan(2);
    expect(readPlan(moved, today)).toBe(moved);
  }
});
