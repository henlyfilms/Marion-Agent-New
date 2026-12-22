import { expect, it } from "vitest";
import { parseMoney } from "./crm-model";

it.each([
  ["1200", "USD", 120_000],
  ["1,200", "USD", 120_000],
  ["1.200", "EUR", 120_000],
  ["1,200.50", "USD", 120_050],
  ["1.200,50", "EUR", 120_050],
  ["1'200.00", "CHF", 120_000],
  ["1 200,5", "PLN", 120_050],
  ["1,200,000", "USD", 120_000_000],
  ["12,5", "EUR", 1250],
  ["1,200", "JPY", 1200],
  ["1.234", "KWD", 1234],
  ["1,200.500", "KWD", 1_200_500],
  ["1,200,000", "KWD", 1_200_000_000],
  ["1’200.00", "CHF", 120_000],
])("reads %s in %s", (text, currency, minor) => {
  expect(parseMoney(text, currency)).toBe(minor);
});

it.each(["", "abc", "-5", "1,20,0", "12,34.50", "1.2.3", "0,125", "1,2005", "1200.505"])("refuses %s", (text) => {
  expect(parseMoney(text, "USD")).toBeNull();
});

it("refuses an amount with two meanings in a currency with three decimals", () => {
  expect(parseMoney("1,200", "KWD")).toBeNull();
});
