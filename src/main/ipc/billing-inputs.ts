import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  BILLING_API_PROVIDERS,
  BILLING_INTERVALS,
  BILLING_KEY_PROVIDERS,
  BILLING_LIMITS,
  BILLING_PLAN_PROVIDERS,
  BILLING_SERVICES,
  type BillingAddPaymentsInput,
  type BillingAgentsInput,
  type BillingBalanceInput,
  type BillingEditPaymentInput,
  type BillingKeyInput,
  type BillingMailReference,
  type BillingOverviewInput,
  type BillingPaymentInput,
  type BillingPaymentReference,
  type BillingPlanInput,
  isBillingDay,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isBoolean, isOneOf } from "@marion/contracts/runtime-values";
import { isObject, requireString } from "./validation";

function request(value: unknown): DynamicRecord {
  if (!isObject(value)) throw new Error("The billing request is required.");
  return value;
}

function billingAmount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > BILLING_LIMITS.amountUsd)
    throw new Error("The billing amount is invalid.");
  return Math.round(value * 100) / 100;
}

function billingPaid(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("The billing amount is invalid.");
  return value < 0 ? -billingAmount(-value) : billingAmount(value);
}

function billingDate(value: unknown): string {
  if (!isBillingDay(value)) throw new Error("The billing date is invalid.");
  return value;
}

function billingPayment(value: unknown): BillingPaymentInput {
  const payment = request(value);
  if (typeof payment.note !== "string" || payment.note.length > BILLING_LIMITS.note)
    throw new Error("The billing note is invalid.");
  return { date: billingDate(payment.date), amountUsd: billingPaid(payment.amountUsd), note: payment.note.trim() };
}

export function parseBillingOverviewInput(value: unknown): BillingOverviewInput {
  const input = request(value);
  if (!isBoolean(input.refresh)) throw new Error("The billing refresh choice is invalid.");
  return { refresh: input.refresh };
}

export function parseBillingPlanInput(value: unknown): BillingPlanInput {
  const input = request(value);
  if (!isOneOf(BILLING_PLAN_PROVIDERS, input.provider)) throw new Error("The billing provider is invalid.");
  if (!isOneOf(BILLING_INTERVALS, input.interval)) throw new Error("The billing interval is invalid.");
  return {
    provider: input.provider,
    name: input.name === null ? null : requireString(input.name, "name", BILLING_LIMITS.name).trim() || null,
    priceUsd: input.priceUsd === null ? null : billingAmount(input.priceUsd),
    interval: input.interval,
    nextDate: input.nextDate === null ? null : billingDate(input.nextDate),
  };
}

export function parseBillingAddPaymentsInput(value: unknown): BillingAddPaymentsInput {
  const input = request(value);
  if (!isOneOf(BILLING_SERVICES, input.service)) throw new Error("The billing service is invalid.");
  if (
    !Array.isArray(input.payments) ||
    input.payments.length === 0 ||
    input.payments.length > BILLING_LIMITS.paymentsPerRequest
  )
    throw new Error("The billing payments are invalid.");
  if (!isOneOf(["typed", "pasted"], input.source)) throw new Error("The billing payment source is invalid.");
  const added = { service: input.service, source: input.source, payments: input.payments.map(billingPayment) };
  return input.mailId === undefined
    ? added
    : { ...added, mailId: requireString(input.mailId, "mailId", BILLING_LIMITS.id) };
}

export function parseBillingEditPaymentInput(value: unknown): BillingEditPaymentInput {
  const input = request(value);
  if (!isOneOf(BILLING_SERVICES, input.service)) throw new Error("The billing service is invalid.");
  return { id: requireString(input.id, "id", BILLING_LIMITS.id), service: input.service, ...billingPayment(value) };
}

export function parseBillingPaymentReference(value: unknown): BillingPaymentReference {
  return { id: requireString(request(value).id, "id", BILLING_LIMITS.id) };
}

export function parseBillingMailReference(value: unknown): BillingMailReference {
  return { id: requireString(request(value).id, "id", BILLING_LIMITS.id) };
}

export function parseBillingKeyInput(value: unknown): BillingKeyInput {
  const input = request(value);
  if (!isOneOf(BILLING_KEY_PROVIDERS, input.provider)) throw new Error("The billing provider is invalid.");
  if (input.key === null) return { provider: input.provider, key: null };
  if (typeof input.key !== "string" || input.key.length > BILLING_LIMITS.key || input.key.trim() === "")
    throw new Error("The billing key is invalid.");
  return { provider: input.provider, key: input.key.trim() };
}

export function parseBillingBalanceInput(value: unknown): BillingBalanceInput {
  const input = request(value);
  if (!isOneOf(BILLING_API_PROVIDERS, input.provider)) throw new Error("The billing provider is invalid.");
  return {
    provider: input.provider,
    balanceUsd: input.balanceUsd === null ? null : billingAmount(input.balanceUsd),
  };
}

export function parseBillingAgentsInput(value: unknown): BillingAgentsInput {
  const { agentIds } = request(value);
  if (!Array.isArray(agentIds) || agentIds.length > BILLING_LIMITS.agents)
    throw new Error("The billing bots are invalid.");
  return {
    agentIds: [...new Set(agentIds.map((agentId) => requireString(agentId, "agentId", INPUT_LIMITS.identifier)))],
  };
}
