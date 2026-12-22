import {
  addBillingMonths,
  type BillingService,
  billingPeriodAt,
  isBillingDay,
  parseBillingHistory,
  readBillingAmount,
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

  it("never counts an unpaid, refunded, foreign or empty row, and takes a negative row as a refund", () => {
    expect(
      parseBillingHistory(
        "Dec 9, 2026 $100.00 Void\nDec 8, 2026 $20.00 Failed\nDec 7, 2026 €20.00 Paid\nDec 6, 2026 Paid\nDec 5, 2026 -$20.00\nDec 4, 2026 $20.00 Paid",
      ),
    ).toEqual({
      payments: [
        { date: "2026-12-05", amountUsd: -20, note: "" },
        { date: "2026-12-04", amountUsd: 20, note: "" },
      ],
      skipped: 4,
    });
  });

  it("reads Google charges, which show as negative amounts, and its refunds", () => {
    const text =
      "Dec 15, 2026\nGoogle One\n-$100.00\nNov 15, 2026\nGoogle One\n−$19.99\nNov 1, 2026\nGoogle One\n+$9.99";
    expect(parseBillingHistory(text, "google").payments.map((payment) => payment.amountUsd)).toEqual([
      100, 19.99, -9.99,
    ]);
    expect(parseBillingHistory(text, "claude").payments.map((payment) => payment.amountUsd)).toEqual([
      -100, -19.99, 9.99,
    ]);
  });

  it("takes the first day of a period and the total of an invoice with tax", () => {
    expect(
      parseBillingHistory(
        "Dec 8, 2026 – Jan 8, 2027 Max plan $100.00\nSubtotal $100.00\nTax $6.25\nTotal $106.25\nAmount paid $106.25",
      ),
    ).toEqual({ payments: [{ date: "2026-12-08", amountUsd: 106.25, note: "" }], skipped: 0 });
    expect(parseBillingHistory("Dec 8, 2026 $20.00\nTotal $320.00").payments[0]?.amountUsd).toBe(20);
  });

  it("reads rows with the amount before the date", () => {
    const expected = [
      { date: "2026-12-05", amountUsd: 20, note: "" },
      { date: "2026-11-05", amountUsd: 100, note: "" },
    ];
    for (const text of [
      "$20.00 Dec 5, 2026 Paid\n$100.00 Nov 5, 2026 Paid\n$90.00 Oct 5, 2026 Void",
      "$20.00\nDec 5, 2026\n$100.00\nNov 5, 2026",
    ])
      expect(parseBillingHistory(text).payments).toEqual(expected);
  });

  it("takes the day of the charge, not the day on which it is due or renews", () => {
    const first = (text: string) => parseBillingHistory(text).payments.map(({ date, amountUsd }) => [date, amountUsd]);
    expect(first("Dec 9, 2026 Max plan (renews Jan 9, 2027) $106.25")).toEqual([["2026-12-09", 106.25]]);
    expect(first("Invoice Dec 1, 2026 Due Dec 31, 2026 $50.00")).toEqual([["2026-12-01", 50]]);
    expect(first("Dec 1, 2026\nDue Dec 31, 2026\n$50.00\nPaid")).toEqual([["2026-12-01", 50]]);
    expect(first("Due Dec 1, 2026 $50.00\nDue Nov 1, 2026 $40.00")).toEqual([
      ["2026-12-01", 50],
      ["2026-11-01", 40],
    ]);
    expect(first("Dec 9, 2026 $20.00 Nov 9, 2026 $20.00")).toHaveLength(2);
  });

  it("refuses other dollars and future dates", () => {
    expect(parseBillingHistory("Dec 9, 2026 CA$27.00\nDec 8, 2026 $27.00 CAD\nDec 7, 2026 A$30").payments).toEqual([]);
    expect(parseBillingHistory("Dec 9, 2026 US$27.00\nDec 8, 2026 Pro$20.00").payments).toHaveLength(2);
    expect(parseBillingHistory("Jan 9, 2027 $27.00", "claude", "2026-12-22")).toEqual({ payments: [], skipped: 1 });
  });

  const read = (text: string, service: BillingService = "claude") => {
    const { payments, skipped } = parseBillingHistory(text, service, "2026-12-22");
    return { rows: payments.map(({ date, amountUsd }) => [date, amountUsd]), skipped };
  };

  it("keeps a status with its own row when the status is in front", () => {
    const rows = [
      ["Paid", "$20.00", "Dec 16, 2026"],
      ["Void", "$30.00", "Nov 16, 2026"],
      ["Paid", "$40.00", "Oct 16, 2026"],
    ];
    const expected = {
      rows: [
        ["2026-12-16", 20],
        ["2026-10-16", 40],
      ],
      skipped: 1,
    };
    expect(read(rows.map((row) => row.join("\t")).join("\n"))).toEqual(expected);
    expect(read(rows.flat().join("\n"))).toEqual(expected);
    expect(read(rows.map(([state, amount, date]) => `${state}\t${date}\t${amount}`).join("\n"))).toEqual(expected);
    expect(read("Paid\nOpen\nDec 9, 2026\n$20.00\nDec 8, 2026\n$30.00").rows).toHaveLength(2);
    expect(read("Dec 9, 2026 $20.00\nVoid\nDec 8, 2026 $30.00\nPaid")).toEqual({
      rows: [["2026-12-08", 30]],
      skipped: 1,
    });
  });

  it("reads a decimal comma, and refuses each other currency", () => {
    expect(read("Dec 9, 2026 $106,25\nNov 9, 2026 US$ 1.020,00\nOct 9, 2026 $1,150").rows).toEqual([
      ["2026-12-09", 106.25],
      ["2026-11-09", 1020],
      ["2026-10-09", 1150],
    ]);
    for (const amount of [
      "₺649.99",
      "₱1,150.00",
      "RM 99.90",
      "199.00 kr",
      "AED 73.00",
      "Rp 20.000",
      "20,00 €",
      "99.90 zł",
    ])
      expect(read(`Dec 9, 2026 ${amount} Paid`), amount).toEqual({ rows: [], skipped: 1 });
    expect(readBillingAmount("106,25")).toBe(106.25);
    expect(readBillingAmount("1,250")).toBe(1250);
    expect(readBillingAmount("1,25,0")).toBeNull();
    expect(readBillingAmount("1.234")).toBeNull();
  });

  it("finds out from the whole list if the day or the month comes first", () => {
    expect(read("09/12/2026 $20.00\n16/10/2026 $20.00").rows).toEqual([
      ["2026-12-09", 20],
      ["2026-10-16", 20],
    ]);
    expect(read("12/09/2026 $20.00\n10/16/26 $20.00").rows).toEqual([
      ["2026-12-09", 20],
      ["2026-10-16", 20],
    ]);
    expect(read("9.12.2026 $20.00").rows).toEqual([["2026-12-09", 20]]);
  });

  it("takes the total with tax from lines and from columns", () => {
    const invoice = "Subtotal $100.00\nTotal excluding tax $100.00\nTax (6.25%) $6.25\nTotal $106.25\nAmount due $0.00";
    expect(read(`Dec 9, 2026\n${invoice}`).rows).toEqual([["2026-12-09", 106.25]]);
    expect(read(`Dec 9, 2026 Max plan $100.00\n${invoice}`).rows).toEqual([["2026-12-09", 106.25]]);
    for (const [cell, line] of [
      ["\t", "\n"],
      ["\n", "\n"],
    ])
      expect(
        read(
          [
            ["Date", "Subtotal", "Tax", "Total", "Status"],
            ["Dec 9, 2026", "$100.00", "$6.25", "$106.25", "Paid"],
            ["Nov 9, 2026", "$20.00", "$1.25", "$21.25", "Paid"],
          ]
            .map((row) => row.join(cell))
            .join(line),
        ).rows,
      ).toEqual([
        ["2026-12-09", 106.25],
        ["2026-11-09", 21.25],
      ]);
    expect(read("Dec 9, 2026 $106.25 incl. tax\nNov 9, 2026 Total (including VAT) $21.25").rows).toEqual([
      ["2026-12-09", 106.25],
      ["2026-11-09", 21.25],
    ]);
  });

  it("counts a refund row once, and no row that was paid back", () => {
    expect(read("Dec 5, 2026 Refund -$20.00\nDec 4, 2026 $20.00 Refunded\nDec 3, 2026 $20.00 Paid")).toEqual({
      rows: [
        ["2026-12-05", -20],
        ["2026-12-03", 20],
      ],
      skipped: 1,
    });
    expect(read("Dec 5, 2026\nGoogle One Refund\n+$19.99", "google").rows).toEqual([["2026-12-05", -19.99]]);
  });

  it("finds the year of a date with no year, and counts what it cannot place", () => {
    expect(read("Dec 15\n−$19.99\nNov 15\n−$19.99\nDec 15, 2025\n−$19.99", "google").rows).toEqual([
      ["2026-12-15", 19.99],
      ["2026-11-15", 19.99],
      ["2025-12-15", 19.99],
    ]);
    expect(read("Dec 28 $20.00").rows).toEqual([["2025-12-28", 20]]);
    expect(read("Dec 9 – Jan 9, 2026 $20.00").rows).toEqual([["2025-12-09", 20]]);
    expect(read("Dec 9, 2026 $20.00\nYesterday $5.00")).toEqual({ rows: [["2026-12-09", 20]], skipped: 1 });
  });

  it("ignores the price in a heading and the renewal date in a footer", () => {
    expect(
      read("Max plan\n$100/month\nDec 9, 2026\n$106.25\nNov 9, 2026\n$21.25\nYour plan renews on Jan 9, 2027").rows,
    ).toEqual([
      ["2026-12-09", 106.25],
      ["2026-11-09", 21.25],
    ]);
    expect(read("$100.00\nDec 9, 2026\n$106.25\nNov 9, 2026\n$21.25\nRenews Jan 9, 2027").rows).toHaveLength(2);
  });

  it("keeps a paid invoice of zero, and the last day of a Modal month", () => {
    expect(read("Dec 9, 2026 $0.00 Paid\nNov 9, 2026 $0.00").rows).toEqual([["2026-12-09", 0]]);
    expect(read("Nov 1 – Nov 30, 2026 $50.00", "modal").rows).toEqual([["2026-11-30", 50]]);
  });

  it("reads one payment from a full receipt", () => {
    const receipt = [
      "Receipt from Anthropic, PBC",
      "Receipt number 2345-6789",
      "Invoice number F3A2B1C4-0001",
      "Date paid December 9, 2026",
      "$106.25 paid on December 9, 2026",
      "Description Qty Unit price Tax Amount",
      "Max plan - 5x",
      "Dec 9, 2026 – Jan 9, 2027",
      "1 $100.00 6.25% $100.00",
      "Subtotal $100.00",
      "Total excluding tax $100.00",
      "Tax (6.25%) $6.25",
      "Total $106.25",
      "Amount paid $106.25",
      "Payment history",
      "Payment method Date Amount paid Receipt number",
      "Visa - 4242 December 9, 2026 $106.25 2345-6789",
    ].join("\n");
    expect(read(receipt)).toEqual({ rows: [["2026-12-09", 106.25]], skipped: 0 });
  });

  it("takes the amount column of a table", () => {
    expect(read("Date\tQty\tUnit price\tAmount\nDec 9, 2026\t2\t$25.00\t$50.00").rows).toEqual([["2026-12-09", 50]]);
    expect(read("Dec 1, 2026\t$82.13\t-$30.00\t$52.13", "modal").rows).toEqual([["2026-12-01", 52.13]]);
    expect(read("Date\tAmount\tBalance\nDec 9, 2026\t$20.00\t$7.00").rows).toEqual([["2026-12-09", 20]]);
  });

  it("takes no limit, balance or other number for a payment", () => {
    for (const text of [
      "$50 monthly spend limit\nResets Jan 1, 2026",
      "Balance $12.34 as of Dec 20, 2026",
      "Dec 9, 2026 12.50 GPU hours",
      "Dec 9, 2026 version 2.15",
      "Dec 9, 2026 at 15.30",
    ])
      expect(read(text).rows, text).toEqual([]);
  });

  it("does not take a word for a currency", () => {
    expect(
      read("Nov 9, 2026\tPaid\t$20.00\nTry Max\nOct 9, 2026\tPaid\t$20.00\tVisa 4242\tTry again").rows,
    ).toHaveLength(2);
    expect(read("Dec 9, 2026 $20.00 (€18.50) Paid\nNov 9, 2026 20 USD\nOct 9, 2026 TRY 20.00").rows).toEqual([
      ["2026-12-09", 20],
      ["2026-11-09", 20],
    ]);
    expect(read("date,amount,status\n2026-12-09,106.25,Paid\n2026-11-09,1020.00,Paid").rows).toEqual([
      ["2026-12-09", 106.25],
      ["2026-11-09", 1020],
    ]);
  });

  it("reads any text in a short time", () => {
    for (const part of ["1,", "$1.", "1.000,", "Dec 9 ", "12/", "due ", "Total $", "$5 Paid Dec 5, 2026\n", "- "]) {
      const started = performance.now();
      parseBillingHistory(part.repeat(200_000 / part.length), "claude", "2026-12-22");
      expect(performance.now() - started, part).toBeLessThan(3_000);
    }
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
