import type { UsageTokens } from "@marion/contracts/ipc";
import {
  bareModelName,
  cacheSavingsAt,
  costByCategory,
  lookupRate,
  type ModelRate,
  ratesForPrompt,
  sumCategoryCost,
  type TokenRates,
  type UsagePricingCategoryCost,
  type UsagePricingTotals,
} from "@marion/contracts/usage-pricing";
import { NO_USAGE_PRICE_SOURCES, type UsagePriceSources } from "./usage-price-catalog";

const EFFECTIVE_DATE = "2026-10-21";
const OPENAI = "https://developers.openai.com/api/docs/pricing";
const CLAUDE = "https://platform.claude.com/docs/en/about-claude/pricing";
const GROK = "https://docs.x.ai/developers/pricing";
const GEMINI = "https://ai.google.dev/gemini-api/docs/pricing";
interface Rates {
  input: number;
  cached: number;
  cacheWrite?: number;
  output: number;
}
interface Price {
  source: string;
  verified?: string;
  short: Rates;
  long?: Rates & { from: number };
  change?: { on: string; short: Rates };
  hourWritesWhenUnsplit?: true;
}
const OPENAI_LONG = 272_001;
const GROK_LONG = 200_000;
const HAIKU_5_5_LONG = 100_001;
const CACHE_WRITE_5M_MULTIPLE = 1.25;
const CACHE_WRITE_1H_MULTIPLE = 2;
const claude = (input: number, cached: number, output: number): Price => ({
  source: CLAUDE,
  short: { input, cached, cacheWrite: input * CACHE_WRITE_5M_MULTIPLE, output },
  hourWritesWhenUnsplit: true,
});
const ANTIGRAVITY_VERIFIED = "2026-10-28";
const antigravityClaude = (input: number, cached: number, output: number): Price => ({
  source: CLAUDE,
  verified: ANTIGRAVITY_VERIFIED,
  short: { input, cached, output },
});
const PRICES: Readonly<Record<string, Price>> = {
  "codex:gpt-6-astra": {
    source: OPENAI,
    short: { input: 10, cached: 1, cacheWrite: 12.5, output: 50 },
    long: { from: OPENAI_LONG, input: 20, cached: 2, cacheWrite: 25, output: 75 },
  },
  "codex:gpt-6.3-astra": {
    source: OPENAI,
    verified: "2026-12-22",
    short: { input: 8, cached: 0.4, cacheWrite: 10, output: 40 },
    long: { from: OPENAI_LONG, input: 16, cached: 0.8, cacheWrite: 20, output: 60 },
  },
  "codex:gpt-6.2-astra": {
    source: OPENAI,
    verified: "2026-11-17",
    short: { input: 8, cached: 0.4, cacheWrite: 10, output: 40 },
    long: { from: OPENAI_LONG, input: 16, cached: 0.8, cacheWrite: 20, output: 60 },
  },
  "codex:gpt-6.2-sol": {
    source: OPENAI,
    verified: "2026-11-17",
    short: { input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 },
    long: { from: OPENAI_LONG, input: 4, cached: 0.2, cacheWrite: 5, output: 15 },
  },
  "codex:gpt-6.1-sol": {
    source: OPENAI,
    short: { input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 },
    long: { from: OPENAI_LONG, input: 4, cached: 0.2, cacheWrite: 5, output: 15 },
  },
  "codex:gpt-6.1-terra": {
    source: OPENAI,
    short: { input: 1, cached: 0.05, cacheWrite: 1.25, output: 5 },
    long: { from: OPENAI_LONG, input: 2, cached: 0.1, cacheWrite: 2.5, output: 7.5 },
  },
  "codex:gpt-6-sol": {
    source: OPENAI,
    short: { input: 2, cached: 0.2, cacheWrite: 2.5, output: 10 },
    long: { from: OPENAI_LONG, input: 4, cached: 0.4, cacheWrite: 5, output: 15 },
  },
  "codex:gpt-6-luna": {
    source: OPENAI,
    short: { input: 0.1, cached: 0.01, cacheWrite: 0.125, output: 0.5 },
    long: { from: OPENAI_LONG, input: 0.2, cached: 0.02, cacheWrite: 0.25, output: 0.75 },
  },
  "codex:gpt-5.6-sol": {
    source: OPENAI,
    short: { input: 4, cached: 0.4, cacheWrite: 5, output: 20 },
    long: { from: OPENAI_LONG, input: 8, cached: 0.8, cacheWrite: 10, output: 30 },
  },
  "codex:gpt-5.6-terra": {
    source: OPENAI,
    short: { input: 2, cached: 0.2, cacheWrite: 2.5, output: 12 },
    long: { from: OPENAI_LONG, input: 4, cached: 0.4, cacheWrite: 5, output: 18 },
  },
  "codex:gpt-5.6-luna": {
    source: OPENAI,
    short: { input: 0.2, cached: 0.02, cacheWrite: 0.25, output: 1.2 },
    long: { from: OPENAI_LONG, input: 0.4, cached: 0.04, cacheWrite: 0.5, output: 1.8 },
  },
  "codex:gpt-5.5": {
    source: OPENAI,
    short: { input: 5, cached: 0.5, cacheWrite: 5, output: 30 },
    long: { from: OPENAI_LONG, input: 10, cached: 1, cacheWrite: 10, output: 45 },
  },
  "grok:grok-4.6": {
    source: GROK,
    short: { input: 2, cached: 0.5, output: 6 },
    long: { from: GROK_LONG, input: 4, cached: 1, output: 12 },
  },
  "grok:grok-build-0.1": {
    source: GROK,
    short: { input: 1, cached: 0.2, output: 2 },
    long: { from: GROK_LONG, input: 2, cached: 0.4, output: 4 },
  },
  "claude:claude-fable-5-2": claude(8, 0.2, 40),
  "claude:claude-fable-5-1": claude(10, 0.25, 50),
  "claude:claude-fable-5": claude(10, 1, 50),
  "claude:claude-opus-5-6": claude(4, 0.2, 20),
  "claude:claude-opus-5-5": claude(4, 0.2, 20),
  "claude:claude-opus-5": claude(5, 0.5, 25),
  "claude:claude-opus-4-8": claude(5, 0.5, 25),
  "claude:claude-opus-4-7": claude(5, 0.5, 25),
  "claude:claude-opus-4-6": claude(5, 0.5, 25),
  "claude:claude-sonnet-5-6": claude(2, 0.1, 10),
  "claude:claude-sonnet-5-5": claude(2, 0.1, 10),
  "claude:claude-sonnet-5": claude(2, 0.2, 10),
  "claude:claude-sonnet-4-6": claude(3, 0.3, 15),
  "claude:claude-haiku-5-5": {
    source: CLAUDE,
    short: { input: 0.1, cached: 0.01, cacheWrite: 0.1 * CACHE_WRITE_5M_MULTIPLE, output: 0.5 },
    long: { from: HAIKU_5_5_LONG, input: 0.5, cached: 0.05, cacheWrite: 0.5 * CACHE_WRITE_5M_MULTIPLE, output: 2.5 },
    hourWritesWhenUnsplit: true,
  },
  "claude:claude-haiku-4-5": claude(1, 0.1, 5),
  "antigravity:gemini-4-argon": {
    source: GEMINI,
    verified: ANTIGRAVITY_VERIFIED,
    short: { input: 2, cached: 0.1, output: 10 },
    change: { on: "2026-12-01", short: { input: 4, cached: 0.2, output: 20 } },
  },
  "antigravity:gemini-4-carbon": {
    source: GEMINI,
    verified: "2026-11-27",
    short: { input: 2, cached: 0.1, output: 10 },
    change: { on: "2026-12-01", short: { input: 4, cached: 0.2, output: 20 } },
  },
  "antigravity:gemini-4-hydrogen": {
    source: GEMINI,
    verified: "2026-11-18",
    short: { input: 1.5, cached: 0.075, output: 7.5 },
  },
  "antigravity:gemini-4-neon": {
    source: GEMINI,
    verified: "2026-11-22",
    short: { input: 3, cached: 0.15, output: 15 },
  },
  "antigravity:gemini-3.8-flash": {
    source: GEMINI,
    verified: ANTIGRAVITY_VERIFIED,
    short: { input: 0.75, cached: 0.075, output: 3.75 },
    change: { on: "2027-01-01", short: { input: 1.5, cached: 0.15, output: 7.5 } },
  },
  "antigravity:claude-opus-5-5": antigravityClaude(4, 0.2, 20),
  "antigravity:claude-sonnet-5-5": antigravityClaude(2, 0.1, 10),
};

function priceOf(provider: string, model: string): Price | undefined {
  const price = PRICES[`${provider}:${provider === "claude" ? model.replace(/\[1m\]$/, "") : model}`];
  if (price || provider !== "antigravity") return price;
  const effort = /-(minimal|low|medium|high)$/.exec(model);
  return effort ? PRICES[`${provider}:${model.slice(0, effort.index)}`] : undefined;
}

export function inputPrice(provider: string, model: string): number | null {
  return priceOf(provider, model)?.short.input ?? null;
}

const LITELLM_PROVIDER_PREFIX: Readonly<Record<string, string>> = {
  antigravity: "gemini",
  claude: "anthropic",
  codex: "openai",
  grok: "xai",
  kimi: "moonshot",
  mistral: "mistral",
};
const EFFORT_SUFFIX = /-(?:minimal|low|medium|high)$/u;
const CONTEXT_VARIANT = /\[[^\]]*\]$/u;

type UsageEstimateReason = "cacheWriteDefault" | "contextTier" | "partialTokens";

export interface UsageCostEstimate {
  cost: number | null;
  basis: string | null;
  estimated: boolean;
  categories: UsagePricingCategoryCost | null;
  cacheSavings: number;
}

const UNPRICED: UsageCostEstimate = { cost: null, basis: null, estimated: false, categories: null, cacheSavings: 0 };

interface ResolvedRate {
  pricing: "override" | "catalog" | "curated";
  rateModel: string;
  rate: ModelRate;
  defaultedCacheWrite: boolean;
  hourWritesWhenUnsplit?: boolean;
  effectiveDate?: string;
  url?: string;
}

function unique(values: readonly (string | undefined)[]): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

function modelNames(provider: string, model: string, aliases: ReadonlyMap<string, string>): string[] {
  const plain = model.trim().replace(CONTEXT_VARIANT, "");
  const effortless = provider === "antigravity" ? plain.replace(EFFORT_SUFFIX, "") : plain;
  return unique([aliases.get(model.trim()), aliases.get(plain), model, plain, effortless, bareModelName(effortless)]);
}

function catalogNames(provider: string, model: string, aliases: ReadonlyMap<string, string>): string[] {
  const names = modelNames(provider, model, aliases);
  const prefix = LITELLM_PROVIDER_PREFIX[provider];
  const bare = bareModelName(names.at(-1) ?? model);
  return unique([
    aliases.get(model.trim()),
    `${provider}/${model.trim()}`,
    prefix ? `${prefix}/${bare}` : undefined,
    ...names,
  ]);
}

function tokenRates(rates: Rates, cacheWrite: number): TokenRates {
  return {
    inputCostPerToken: rates.input / 1_000_000,
    outputCostPerToken: rates.output / 1_000_000,
    cacheReadCostPerToken: rates.cached / 1_000_000,
    cacheCreationCostPerToken: cacheWrite / 1_000_000,
    cacheCreation1hCostPerToken: (rates.input * CACHE_WRITE_1H_MULTIPLE) / 1_000_000,
  };
}

function curatedRate(price: Price, occurredAt: string): { rate: ModelRate; defaulted: boolean; effectiveDate: string } {
  const changed = price.change && occurredAt >= price.change.on ? price.change : null;
  const short = changed?.short ?? price.short;
  const writeOf = (rates: Rates) => rates.cacheWrite ?? rates.input * CACHE_WRITE_5M_MULTIPLE;
  const base = tokenRates(short, writeOf(short));
  const long = price.long;
  return {
    rate: {
      ...base,
      fast: null,
      ultrafast: null,
      contextTiers: long
        ? [
            {
              thresholdTokens: long.from - 1,
              rate: { ...tokenRates(long, writeOf(long)), fast: null, ultrafast: null },
            },
          ]
        : [],
    },
    defaulted: short.cacheWrite === undefined || (long !== undefined && long.cacheWrite === undefined),
    effectiveDate: changed?.on ?? price.verified ?? EFFECTIVE_DATE,
  };
}

function resolveRate(
  provider: string,
  model: string,
  occurredAt: string,
  sources: UsagePriceSources,
): ResolvedRate | null {
  for (const name of modelNames(provider, model, sources.aliases)) {
    const rate = sources.overrides.get(name);
    if (rate) return { pricing: "override", rateModel: name, rate, defaultedCacheWrite: false };
  }
  for (const name of catalogNames(provider, model, sources.aliases)) {
    const rate = lookupRate(sources.rates, name);
    if (rate) return { pricing: "catalog", rateModel: name, rate, defaultedCacheWrite: false };
  }
  const price = priceOf(provider, model);
  if (!price) return null;
  const curated = curatedRate(price, occurredAt);
  return {
    pricing: "curated",
    rateModel: model,
    rate: curated.rate,
    defaultedCacheWrite: curated.defaulted,
    hourWritesWhenUnsplit: price.hourWritesWhenUnsplit === true,
    effectiveDate: curated.effectiveDate,
    url: price.source,
  };
}

function requestPrompt(
  rate: ModelRate,
  input: number,
  lastRequestInputTokens: number | null,
  smallestRequestInputTokens: number | null,
): { prompt: number; estimated: boolean } {
  const thresholds = rate.contextTiers.map((tier) => tier.thresholdTokens);
  if (thresholds.length === 0) return { prompt: input, estimated: false };
  const lowest = Math.min(...thresholds);
  if (input <= lowest || input === lastRequestInputTokens) return { prompt: input, estimated: false };
  if (smallestRequestInputTokens !== null && smallestRequestInputTokens > lowest)
    return { prompt: smallestRequestInputTokens, estimated: thresholds.length > 1 };
  return { prompt: lowest, estimated: true };
}

export interface UsagePrice {
  cost: number;
  estimated: boolean;
  reasons: UsageEstimateReason[];
  categories: UsagePricingCategoryCost;
  cacheSavings: number;
  resolved: ResolvedRate;
  rates: TokenRates;
}

const resolvedRates = new WeakMap<UsagePriceSources, Map<string, ResolvedRate | null>>();

function cachedRate(provider: string, model: string, occurredAt: string, sources: UsagePriceSources) {
  let known = resolvedRates.get(sources);
  if (!known) {
    known = new Map();
    resolvedRates.set(sources, known);
  }
  const key = `${provider}\u0000${model}\u0000${occurredAt.slice(0, 10)}`;
  let resolved = known.get(key);
  if (resolved === undefined) {
    resolved = resolveRate(provider, model, occurredAt, sources);
    known.set(key, resolved);
  }
  return resolved;
}

export function priceUsageTokens(
  provider: string,
  model: string,
  tokens: UsageTokens,
  lastRequestInputTokens: number | null,
  smallestRequestInputTokens: number | null,
  occurredAt: string,
  sources: UsagePriceSources,
  onlyOverride = false,
  cacheCreation1hTokens: number | null = null,
): UsagePrice | null {
  const known = [tokens.uncachedInput, tokens.cachedInput, tokens.cacheCreation, tokens.output];
  if (known.every((value) => value === null)) return null;
  const resolved = cachedRate(provider, model, occurredAt, sources);
  if (!resolved || (onlyOverride && resolved.pricing !== "override")) return null;
  const totals: UsagePricingTotals = {
    uncachedInputTokens: tokens.uncachedInput ?? 0,
    cachedInputTokens: tokens.cachedInput ?? 0,
    cacheCreationTokens: tokens.cacheCreation ?? 0,
    outputTokens: tokens.output ?? 0,
  };
  const input = totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens;
  const tier = requestPrompt(resolved.rate, input, lastRequestInputTokens, smallestRequestInputTokens);
  const rates = ratesForPrompt(resolved.rate, "standard", tier.prompt);
  const hourWrites = cacheCreation1hTokens ?? (resolved.hourWritesWhenUnsplit ? totals.cacheCreationTokens : 0);
  const categories = costByCategory(totals, rates, hourWrites);
  const reasons: UsageEstimateReason[] = [];
  if (known.some((value) => value === null)) reasons.push("partialTokens");
  if (tier.estimated) reasons.push("contextTier");
  if (resolved.defaultedCacheWrite && totals.cacheCreationTokens > 0) reasons.push("cacheWriteDefault");
  return {
    cost: sumCategoryCost(categories),
    estimated: reasons.length > 0,
    reasons,
    categories,
    cacheSavings: cacheSavingsAt(totals, rates),
    resolved,
    rates,
  };
}

export function estimateUsageCost(
  provider: string,
  model: string,
  tokens: UsageTokens,
  lastRequestInputTokens: number | null,
  smallestRequestInputTokens: number | null = null,
  occurredAt: string = new Date().toISOString(),
  sources: UsagePriceSources = NO_USAGE_PRICE_SOURCES,
  cacheCreation1hTokens: number | null = null,
): UsageCostEstimate {
  const price = priceUsageTokens(
    provider,
    model,
    tokens,
    lastRequestInputTokens,
    smallestRequestInputTokens,
    occurredAt,
    sources,
    false,
    cacheCreation1hTokens,
  );
  if (!price) return UNPRICED;
  const { resolved, rates, reasons } = price;
  const perMillion = (value: number) => Math.round(value * 1_000_000 * 1e9) / 1e9;
  return {
    cost: price.cost,
    basis: JSON.stringify({
      pricing: resolved.pricing,
      ...(resolved.effectiveDate ? { effectiveDate: resolved.effectiveDate } : {}),
      model,
      ...(resolved.rateModel === model ? {} : { rateModel: resolved.rateModel }),
      context: rates === resolved.rate ? "short" : "long",
      input: perMillion(rates.inputCostPerToken),
      cached: perMillion(rates.cacheReadCostPerToken),
      cacheWrite: perMillion(rates.cacheCreationCostPerToken),
      ...(cacheCreation1hTokens !== null && cacheCreation1hTokens > 0
        ? { cacheWrite1h: perMillion(rates.cacheCreation1hCostPerToken), cacheWrite1hTokens: cacheCreation1hTokens }
        : {}),
      output: perMillion(rates.outputCostPerToken),
      ...(resolved.url ? { source: resolved.url } : {}),
      ...(reasons.length > 0 ? { estimated: reasons } : {}),
    }),
    estimated: price.estimated,
    categories: price.categories,
    cacheSavings: price.cacheSavings,
  };
}
