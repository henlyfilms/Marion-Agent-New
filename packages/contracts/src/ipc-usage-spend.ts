import { type DynamicRecord, isDynamicRecord, isString } from "./runtime-values";
import {
  USAGE_BILLING_KINDS,
  type UsageBillingKind,
  type UsagePricingCategoryCost,
  type UsageTokenBreakdown,
  usageTokenBreakdown,
} from "./usage-pricing";

export interface UsageSpendTokens {
  uncachedInput: number;
  cachedInput: number;
  cacheCreation: number;
  output: number;
}

export interface UsageSpendCost {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  unsplit: number;
}

export interface UsageSpendBilling {
  costUsd: number;
  processedTokens: number;
  records: number;
}

export interface UsageSpendTotals {
  processedTokens: number;
  cachedTokens: number;
  uncachedTokens: number;
  tokens: UsageSpendTokens;
  costUsd: number;
  costByType: UsageSpendCost;
  cacheSavingsUsd: number;
  estimatedCostUsd: number;
  billing: Record<UsageBillingKind, UsageSpendBilling>;
  unpricedRecords: number;
  unpricedTokens: number;
  records: number;
}

export interface UsageSpendUnpricedModel {
  provider: string;
  model: string;
  processedTokens: number;
  records: number;
}

export interface UsageSpend {
  totals: UsageSpendTotals;
  unpriced: UsageSpendUnpricedModel[];
  providers: (UsageSpendTotals & { provider: string })[];
  models: (UsageSpendTotals & { provider: string; model: string })[];
  agents: (UsageSpendTotals & { agentId: string })[];
  skills: (UsageSpendTotals & { skill: string })[];
  days: (UsageSpendTotals & { date: string })[];
  hours: (UsageSpendTotals & { hour: string; provider: string })[];
}

export interface UsageSpendEntry {
  tokens: {
    uncachedInput: number | null;
    cachedInput: number | null;
    cacheCreation: number | null;
    output: number | null;
  };
  costUsd: number | null;
  categories: UsagePricingCategoryCost | null;
  cacheSavingsUsd: number;
  estimated: boolean;
  billing: UsageBillingKind;
}

export function usageSpendBreakdown(tokens: UsageSpendEntry["tokens"]): UsageTokenBreakdown {
  return usageTokenBreakdown({
    uncachedInputTokens: tokens.uncachedInput ?? 0,
    cachedInputTokens: tokens.cachedInput ?? 0,
    cacheCreationTokens: tokens.cacheCreation ?? 0,
    outputTokens: tokens.output ?? 0,
  });
}

function emptyBilling(): Record<UsageBillingKind, UsageSpendBilling> {
  return {
    api: { costUsd: 0, processedTokens: 0, records: 0 },
    subscription: { costUsd: 0, processedTokens: 0, records: 0 },
    free: { costUsd: 0, processedTokens: 0, records: 0 },
    unknown: { costUsd: 0, processedTokens: 0, records: 0 },
  };
}

export function emptyUsageSpendTotals(): UsageSpendTotals {
  return {
    processedTokens: 0,
    cachedTokens: 0,
    uncachedTokens: 0,
    tokens: { uncachedInput: 0, cachedInput: 0, cacheCreation: 0, output: 0 },
    costUsd: 0,
    costByType: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, unsplit: 0 },
    cacheSavingsUsd: 0,
    estimatedCostUsd: 0,
    billing: emptyBilling(),
    unpricedRecords: 0,
    unpricedTokens: 0,
    records: 0,
  };
}

export function addUsageSpend(target: UsageSpendTotals, entry: UsageSpendEntry): void {
  const breakdown = usageSpendBreakdown(entry.tokens);
  target.records += 1;
  target.processedTokens += breakdown.processed;
  target.cachedTokens += breakdown.cached;
  target.uncachedTokens += breakdown.uncached;
  target.tokens.uncachedInput += entry.tokens.uncachedInput ?? 0;
  target.tokens.cachedInput += entry.tokens.cachedInput ?? 0;
  target.tokens.cacheCreation += entry.tokens.cacheCreation ?? 0;
  target.tokens.output += entry.tokens.output ?? 0;
  const billing = target.billing[entry.billing];
  billing.records += 1;
  billing.processedTokens += breakdown.processed;
  if (entry.costUsd === null) {
    target.unpricedRecords += 1;
    target.unpricedTokens += breakdown.processed;
    return;
  }
  target.costUsd += entry.costUsd;
  billing.costUsd += entry.costUsd;
  target.cacheSavingsUsd += entry.cacheSavingsUsd;
  if (entry.estimated) target.estimatedCostUsd += entry.costUsd;
  if (entry.categories) {
    target.costByType.input += entry.categories.input;
    target.costByType.cacheRead += entry.categories.cacheRead;
    target.costByType.cacheWrite += entry.categories.cacheWrite;
    target.costByType.output += entry.categories.output;
  } else target.costByType.unsplit += entry.costUsd;
}

const NAME_LIMIT = 256;

function amount(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) throw new Error("Invalid usage spend amount.");
  return value;
}

function name(value: unknown): string {
  if (!isString(value) || value.length > NAME_LIMIT) throw new Error("Invalid usage spend name.");
  return value;
}

function record(value: unknown): DynamicRecord {
  if (!isDynamicRecord(value)) throw new Error("Invalid usage spend row.");
  return value;
}

function rows(value: unknown): DynamicRecord[] {
  if (!Array.isArray(value)) throw new Error("Invalid usage spend rows.");
  return value.map(record);
}

function decodeTotals(value: unknown): UsageSpendTotals {
  const row = record(value);
  const tokens = record(row.tokens);
  const cost = record(row.costByType);
  const billing = record(row.billing);
  const totals = emptyUsageSpendTotals();
  for (const kind of USAGE_BILLING_KINDS) {
    const entry = record(billing[kind]);
    totals.billing[kind] = {
      costUsd: amount(entry.costUsd),
      processedTokens: amount(entry.processedTokens),
      records: amount(entry.records),
    };
  }
  return {
    ...totals,
    processedTokens: amount(row.processedTokens),
    cachedTokens: amount(row.cachedTokens),
    uncachedTokens: amount(row.uncachedTokens),
    tokens: {
      uncachedInput: amount(tokens.uncachedInput),
      cachedInput: amount(tokens.cachedInput),
      cacheCreation: amount(tokens.cacheCreation),
      output: amount(tokens.output),
    },
    costUsd: amount(row.costUsd),
    costByType: {
      input: amount(cost.input),
      cacheRead: amount(cost.cacheRead),
      cacheWrite: amount(cost.cacheWrite),
      output: amount(cost.output),
      unsplit: amount(cost.unsplit),
    },
    cacheSavingsUsd: amount(row.cacheSavingsUsd),
    estimatedCostUsd: amount(row.estimatedCostUsd),
    unpricedRecords: amount(row.unpricedRecords),
    unpricedTokens: amount(row.unpricedTokens),
    records: amount(row.records),
  };
}

export function decodeUsageSpend(value: unknown): UsageSpend {
  const spend = record(value);
  return {
    totals: decodeTotals(spend.totals),
    unpriced: rows(spend.unpriced).map((row) => ({
      provider: name(row.provider),
      model: name(row.model),
      processedTokens: amount(row.processedTokens),
      records: amount(row.records),
    })),
    providers: rows(spend.providers).map((row) => ({ ...decodeTotals(row), provider: name(row.provider) })),
    models: rows(spend.models).map((row) => ({
      ...decodeTotals(row),
      provider: name(row.provider),
      model: name(row.model),
    })),
    agents: rows(spend.agents).map((row) => ({ ...decodeTotals(row), agentId: name(row.agentId) })),
    skills: rows(spend.skills).map((row) => ({ ...decodeTotals(row), skill: name(row.skill) })),
    days: rows(spend.days).map((row) => ({ ...decodeTotals(row), date: name(row.date) })),
    hours: rows(spend.hours).map((row) => ({
      ...decodeTotals(row),
      hour: name(row.hour),
      provider: row.provider === undefined ? "" : name(row.provider),
    })),
  };
}
