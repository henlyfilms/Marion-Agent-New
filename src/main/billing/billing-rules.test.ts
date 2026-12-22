import {
  addBillingMonths,
  billingPeriodAt,
  isBillingDay,
  parseBillingHistory,
  sumBillingPayments,
} from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";

describe("billing dates", () => {
  it("keeps the billing day and clamps it in short months", () => {
    expect(addBillingMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(addBillingMonths("2026-01-31", 2)).toBe("2026-03-31");
    expect(addBillingMonths("2026-12-16", 1)).toBe("2027-01-16");
    expect(addBillingMonths("2027-01-16", -1)).toBe("2026-12-16");
    expect(addBillingMonths("2028-02-29", 12)).toBe("2029-02-28");
  });

  it("finds the period that holds today", () => {
    expect(billingPeriodAt("2026-07-09", "month", "2026-12-22")).toEqual({ start: "2026-12-09", next: "2027-01-09" });
    expect(billingPeriodAt("2026-07-09", "month", "2027-01-08")).toEqual({ start: "2026-12-09", next: "2027-01-09" });
    expect(billingPeriodAt("2026-07-09", "month", "2027-01-09")).toEqual({ start: "2027-01-09", next: "2027-02-09" });
    expect(billingPeriodAt("2027-01-20", "month", "2026-12-22")).toEqual({ start: "2026-12-20", next: "2027-01-20" });
    expect(billingPeriodAt("2025-03-01", "year", "2026-12-22")).toEqual({ start: "2026-03-01", next: "2027-03-01" });
    expect(billingPeriodAt("2026-08-31", "month", "2026-09-30")).toEqual({ start: "2026-09-30", next: "2026-10-31" });
  });

  it("refuses dates that do not exist", () => {
    expect(isBillingDay("2026-02-29")).toBe(false);
    expect(isBillingDay("2028-02-29")).toBe(true);
    expect(isBillingDay("2026-2-9")).toBe(false);
  });
});

describe("pasted billing history", () => {
  it("reads one payment a line", () => {
    expect(parseBillingHistory("Dec 9, 2026\t$106.25\tPaid\tView\nNov 9, 2026\t$21.25\tPaid\tView").payments).toEqual([
      { date: "2026-12-09", amountUsd: 106.25, note: "" },
      { date: "2026-11-09", amountUsd: 21.25, note: "" },
    ]);
  });

  it("reads a table that pastes one cell a line", () => {
    expect(
      parseBillingHistory("Date\nTotal\nStatus\n16 December 2026\nUS$100.00\nPaid\n16 November 2026\nUS$1,200.00\nPaid")
        .payments,
    ).toEqual([
      { date: "2026-12-16", amountUsd: 100, note: "" },
      { date: "2026-11-16", amountUsd: 1200, note: "" },
    ]);
  });

  it("reads ISO and slash dates and amounts with no sign", () => {
    expect(parseBillingHistory("2026-12-01 19.99\n12/15/2026 249.99 USD").payments).toEqual([
      { date: "2026-12-01", amountUsd: 19.99, note: "" },
      { date: "2026-12-15", amountUsd: 249.99, note: "" },
    ]);
  });

  it("never counts an unpaid, refunded, foreign or empty row", () => {
    expect(
      parseBillingHistory(
        "Dec 9, 2026 $100.00 Void\nDec 8, 2026 $20.00 Failed\nDec 7, 2026 €20.00 Paid\nDec 6, 2026 Paid\nDec 5, 2026 -$20.00\nDec 4, 2026 $20.00 Paid",
      ),
    ).toEqual({ payments: [{ date: "2026-12-04", amountUsd: 20, note: "" }], skipped: 5 });
  });

  it("reads Google charges, which show as negative amounts, but not its refunds", () => {
    const text =
      "Dec 15, 2026\nGoogle One\n-$100.00\nNov 15, 2026\nGoogle One\n−$19.99\nNov 1, 2026\nGoogle One\n+$9.99";
    expect(parseBillingHistory(text, "google").payments.map((payment) => payment.amountUsd)).toEqual([100, 19.99]);
    expect(parseBillingHistory(text, "claude").payments.map((payment) => payment.amountUsd)).toEqual([9.99]);
  });

  it("takes the first day of a period and the total of an invoice with tax", () => {
    expect(
      parseBillingHistory(
        "Dec 8, 2026 – Jan 8, 2027 Max plan $100.00\nSubtotal $100.00\nTax $6.25\nTotal $106.25\nAmount paid $106.25",
      ),
    ).toEqual({ payments: [{ date: "2026-12-08", amountUsd: 106.25, note: "" }], skipped: 0 });
    expect(parseBillingHistory("Dec 8, 2026 $20.00\nTotal $320.00").payments[0]?.amountUsd).toBe(20);
  });

  it("ignores text with no dates", () => {
    expect(parseBillingHistory("You paid $20.00 last month")).toEqual({ payments: [], skipped: 0 });
  });
});

describe("billing sums", () => {
  it("keeps confirmed, estimated and unknown payments apart", () => {
    const row = { service: "claude", date: "2026-12-09", note: "" } as const;
    expect(
      sumBillingPayments([
        { ...row, id: "a", amountUsd: 0.1, state: "confirmed" },
        { ...row, id: "b", amountUsd: 0.2, state: "confirmed" },
        { ...row, id: "c", amountUsd: 100, state: "estimated" },
        { ...row, id: "d", amountUsd: null, state: "unknown" },
      ]),
    ).toEqual({ confirmedUsd: 0.3, estimatedUsd: 100, unknownPayments: 1 });
  });
});
