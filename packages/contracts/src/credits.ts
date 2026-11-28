import { isNumber } from "./runtime-values";

const CREDIT_TENTHS = 10;

function creditTenths(credits: number): number {
  return Math.round(credits * CREDIT_TENTHS);
}

export function isCreditAmount(value: unknown): value is number {
  if (!isNumber(value) || !Number.isFinite(value) || value < 0) return false;
  const tenths = creditTenths(value);
  return Number.isSafeInteger(tenths) && Math.abs(value * CREDIT_TENTHS - tenths) < 1e-6;
}
