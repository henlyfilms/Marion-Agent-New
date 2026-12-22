export type UsageBillingKind = "api" | "subscription" | "free" | "unknown";

export const USAGE_BILLING_KINDS: readonly UsageBillingKind[] = [
  "api",
  "subscription",
  "free",
  "unknown",
];

export function isUsageBillingKind(value: unknown): value is UsageBillingKind {
  return USAGE_BILLING_KINDS.some((kind) => kind === value);
}

const FREE_MODEL_IDS = new Set(["opencode/big-pickle"]);
const KEY_ONLY_ROUTERS = ["openrouter", "deepseek", "inception"];
const OLLAMA_CLOUD_MODEL = /[:-]cloud$/u;

export function usageBillingKindOfModel(provider: string, model: string): UsageBillingKind {
  const name = model.trim().toLowerCase();
  if (name.endsWith(":free") || /\bfree$/u.test(name) || FREE_MODEL_IDS.has(name)) return "free";
  if (provider === "opencode" && name.startsWith("opencode-go/")) return "subscription";
  if (provider === "opencode" && name.startsWith("opencode/")) return "api";
  if (provider === "opencode" && KEY_ONLY_ROUTERS.some((router) => name.startsWith(`${router}/`)))
    return "api";
  if (provider === "ollama" && !name.includes("/"))
    return OLLAMA_CLOUD_MODEL.test(name) ? "unknown" : "free";
  if (provider === "opencode" && name.startsWith("ollama/"))
    return OLLAMA_CLOUD_MODEL.test(name) ? "unknown" : "free";
  return "unknown";
}

export type AssumedUsageBilling = Readonly<Partial<Record<string, UsageBillingKind>>>;

export function assumedUsageBillingKind(
  provider: string,
  model: string,
  assumed: AssumedUsageBilling,
): UsageBillingKind {
  const known = usageBillingKindOfModel(provider, model);
  if (known !== "unknown" || model.includes("/")) return known;
  return assumed[provider] ?? "unknown";
}

export interface BilledUsagePrice {
  readonly costUsd: number | null;
  readonly categories: UsagePricingCategoryCost | null;
  readonly cacheSavingsUsd: number;
  readonly estimated: boolean;
}

export const FREE_USAGE_PRICE: BilledUsagePrice = {
  costUsd: 0,
  categories: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
  cacheSavingsUsd: 0,
  estimated: false,
};

export function billedUsagePrice(
  kind: UsageBillingKind,
  price: BilledUsagePrice,
): BilledUsagePrice {
  return kind === "free" ? FREE_USAGE_PRICE : price;
}

export type UsagePricingSpeed = "standard" | "fast" | "ultrafast";

export type UsagePricingCostSource = "providerReported" | "modelPriced" | "unpriced";

export interface UsagePricingTotals {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
}

export interface UsagePricingCategoryCost {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly output: number;
}

export interface UsagePriceOverride {
  readonly inputCostPerMillionTokens: number;
  readonly outputCostPerMillionTokens: number;
  readonly cacheReadCostPerMillionTokens?: number | undefined;
  readonly cacheWriteCostPerMillionTokens?: number | undefined;
}

export interface UsageTokenBreakdown {
  readonly processed: number;
  readonly cached: number;
  readonly uncached: number;
}

export function usageTokenBreakdown(totals: UsagePricingTotals): UsageTokenBreakdown {
  const cached = totals.cachedInputTokens;
  const uncached = totals.uncachedInputTokens + totals.cacheCreationTokens + totals.outputTokens;
  return { processed: cached + uncached, cached, uncached };
}

export interface TokenRates {
  readonly inputCostPerToken: number;
  readonly outputCostPerToken: number;
  readonly cacheReadCostPerToken: number;
  readonly cacheCreationCostPerToken: number;
  readonly cacheCreation1hCostPerToken: number;
}

interface SpeedRates extends TokenRates {
  readonly fast: TokenRates | null;
  readonly ultrafast: TokenRates | null;
}

interface ContextTier {
  readonly thresholdTokens: number;
  readonly rate: SpeedRates;
}

export interface ModelRate extends SpeedRates {
  readonly contextTiers: readonly ContextTier[];
}

export type RateTable = ReadonlyMap<string, ModelRate>;

export const CACHE_WRITE_1H_INPUT_MULTIPLE = 2;

export function createOverrideRateTable(
  overrides: Readonly<Record<string, UsagePriceOverride>>,
): RateTable {
  return new Map(
    Object.entries(overrides).map(([model, prices]) => {
      const cacheCreationCostPerToken =
        (prices.cacheWriteCostPerMillionTokens ?? prices.inputCostPerMillionTokens) / 1_000_000;
      return [
        model.trim(),
        {
          inputCostPerToken: prices.inputCostPerMillionTokens / 1_000_000,
          outputCostPerToken: prices.outputCostPerMillionTokens / 1_000_000,
          cacheReadCostPerToken:
            (prices.cacheReadCostPerMillionTokens ?? prices.inputCostPerMillionTokens) / 1_000_000,
          cacheCreationCostPerToken,
          cacheCreation1hCostPerToken:
            (prices.cacheWriteCostPerMillionTokens ??
              prices.inputCostPerMillionTokens * CACHE_WRITE_1H_INPUT_MULTIPLE) / 1_000_000,
          fast: null,
          ultrafast: null,
          contextTiers: [],
        },
      ];
    }),
  );
}

export function readUsagePriceOverrides(value: unknown): Record<string, UsagePriceOverride> {
  const overrides: Record<string, UsagePriceOverride> = {};
  if (typeof value !== "object" || value === null) return overrides;
  for (const [model, raw] of Object.entries(value as Record<string, unknown>)) {
    if (model.trim().length === 0 || typeof raw !== "object" || raw === null) continue;
    const entry = raw as Record<string, unknown>;
    const input = price(entry["inputCostPerMillionTokens"]);
    const output = price(entry["outputCostPerMillionTokens"]);
    if (input === null || output === null) continue;
    const cacheRead = price(entry["cacheReadCostPerMillionTokens"]);
    const cacheWrite = price(entry["cacheWriteCostPerMillionTokens"]);
    overrides[model.trim()] = {
      inputCostPerMillionTokens: input,
      outputCostPerMillionTokens: output,
      ...(cacheRead === null ? {} : { cacheReadCostPerMillionTokens: cacheRead }),
      ...(cacheWrite === null ? {} : { cacheWriteCostPerMillionTokens: cacheWrite }),
    };
  }
  return overrides;
}

export function readUsageModelAliases(value: unknown): Record<string, string> {
  const aliases: Record<string, string> = {};
  if (typeof value !== "object" || value === null) return aliases;
  for (const [model, target] of Object.entries(value as Record<string, unknown>)) {
    if (typeof target !== "string") continue;
    const from = model.trim();
    const to = target.trim();
    if (from.length > 0 && to.length > 0) aliases[from] = to;
  }
  return aliases;
}

function price(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

export function resolveModelAliases(
  aliases: Readonly<Record<string, string>>,
): ReadonlyMap<string, string> {
  const models = Object.keys(aliases);
  const memo = new Map<string, string | null>();
  for (const model of models) {
    if (memo.has(model)) continue;
    const path: string[] = [];
    let target = model;
    while (Object.hasOwn(aliases, target) && !memo.has(target)) {
      path.push(target);
      memo.set(target, null);
      target = aliases[target]!;
    }
    const terminal = Object.hasOwn(aliases, target) ? (memo.get(target) ?? null) : target;
    for (const alias of path) memo.set(alias, terminal);
  }

  const resolved = new Map<string, string>();
  for (const model of models) {
    const target = memo.get(model);
    if (target !== null && target !== undefined) resolved.set(model, target);
  }
  return resolved;
}

type LiteLlmEntry = Readonly<Record<string, unknown>>;

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readTokenRates(
  entry: LiteLlmEntry,
  suffix: string,
  standard?: TokenRates,
  outputFallback?: number,
): TokenRates | null {
  const input = finiteNumber(entry[`input_cost_per_token${suffix}`]);
  const output = finiteNumber(entry[`output_cost_per_token${suffix}`]) ?? outputFallback ?? null;
  if (input === null || output === null) return null;
  const cacheRate = (
    name: string,
    field: "cacheReadCostPerToken" | "cacheCreationCostPerToken" | "cacheCreation1hCostPerToken",
    fallback = input,
  ) =>
    finiteNumber(entry[`${name}${suffix}`]) ??
    (standard !== undefined && standard.inputCostPerToken > 0
      ? (standard[field] / standard.inputCostPerToken) * input
      : fallback);
  const cacheCreationCostPerToken = cacheRate(
    "cache_creation_input_token_cost",
    "cacheCreationCostPerToken",
  );
  return {
    inputCostPerToken: input,
    outputCostPerToken: output,
    cacheReadCostPerToken: cacheRate("cache_read_input_token_cost", "cacheReadCostPerToken"),
    cacheCreationCostPerToken,
    cacheCreation1hCostPerToken: cacheRate(
      "cache_creation_input_token_cost_above_1hr",
      "cacheCreation1hCostPerToken",
      input * CACHE_WRITE_1H_INPUT_MULTIPLE,
    ),
  };
}

function scaleTokenRates(rates: TokenRates, multiple: number): TokenRates {
  return {
    inputCostPerToken: rates.inputCostPerToken * multiple,
    outputCostPerToken: rates.outputCostPerToken * multiple,
    cacheReadCostPerToken: rates.cacheReadCostPerToken * multiple,
    cacheCreationCostPerToken: rates.cacheCreationCostPerToken * multiple,
    cacheCreation1hCostPerToken: rates.cacheCreation1hCostPerToken * multiple,
  };
}

function fastMultiplier(entry: LiteLlmEntry): number | null {
  const specific = entry["provider_specific_entry"];
  if (typeof specific !== "object" || specific === null) return null;
  const fast = finiteNumber((specific as Record<string, unknown>)["fast"]);
  return fast !== null && fast > 0 ? fast : null;
}

function readSpeedRates(entry: LiteLlmEntry, standard: TokenRates, suffix = ""): SpeedRates {
  const multiple = fastMultiplier(entry);
  return {
    ...standard,
    fast:
      multiple === null
        ? readTokenRates(entry, `${suffix}_priority`, standard)
        : scaleTokenRates(standard, multiple),
    ultrafast: readTokenRates(entry, `${suffix}_ultrafast`, standard),
  };
}

const CONTEXT_TIER_INPUT_KEY =
  /^input_cost_per_token_above_(\d{1,7})k_tokens(?:_priority|_ultrafast)?$/;

function readContextTiers(entry: LiteLlmEntry, base: TokenRates): ContextTier[] {
  const thresholds = new Set<string>();
  for (const key of Object.keys(entry)) {
    const match = CONTEXT_TIER_INPUT_KEY.exec(key);
    if (match !== null) thresholds.add(match[1]!);
  }
  return [...thresholds]
    .map((threshold) => {
      const suffix = `_above_${threshold}k_tokens`;
      const standard = readTokenRates(entry, suffix, base, base.outputCostPerToken) ?? base;
      return {
        thresholdTokens: Number(threshold) * 1_000,
        rate: readSpeedRates(entry, standard, suffix),
      };
    })
    .sort((a, b) => b.thresholdTokens - a.thresholdTokens);
}

const FIRST_PARTY_PROVIDERS = new Set([
  "anthropic",
  "deepseek",
  "gemini",
  "meta",
  "mistral",
  "openai",
  "xai",
]);

export function parseRateTable(document: unknown): RateTable {
  const table = new Map<string, ModelRate>();
  if (typeof document !== "object" || document === null) return table;
  addRateEntries(table, Object.entries(document as Record<string, unknown>));
  addRateAliases(table);
  return table;
}

export function addRateEntries(
  table: Map<string, ModelRate>,
  entries: Iterable<readonly [string, unknown]>,
): void {
  for (const [name, raw] of entries) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw as LiteLlmEntry;
    const standard = readTokenRates(entry, "");
    if (standard === null) continue;

    const key = normalizeRateKey(name);
    if (key.length === 0) continue;
    table.set(key, {
      ...readSpeedRates(entry, standard),
      contextTiers: readContextTiers(entry, standard),
    });
  }
}

export function addRateAliases(table: Map<string, ModelRate>): void {
  const aliasCandidates = new Map<string, { rate: ModelRate | null; firstParty: boolean }>();
  for (const [key, rate] of table) {
    const slash = key.indexOf("/");
    const alias = slash === -1 ? bedrockBaseModelName(key) : bareModelName(key);
    if (alias.length === 0 || alias === key || table.has(alias)) continue;
    const firstParty = slash !== -1 && FIRST_PARTY_PROVIDERS.has(key.slice(0, slash));
    const held = aliasCandidates.get(alias);
    if (held === undefined || (firstParty && !held.firstParty)) {
      aliasCandidates.set(alias, { rate, firstParty });
    } else if (held.rate !== null && firstParty === held.firstParty) {
      aliasCandidates.set(alias, { rate: mergeAliasRate(held.rate, rate), firstParty });
    }
  }
  for (const [alias, { rate }] of aliasCandidates) {
    if (rate !== null) table.set(alias, rate);
  }
}

function sameTokenRates(a: TokenRates | null, b: TokenRates | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.inputCostPerToken === b.inputCostPerToken &&
    a.outputCostPerToken === b.outputCostPerToken &&
    a.cacheReadCostPerToken === b.cacheReadCostPerToken &&
    a.cacheCreationCostPerToken === b.cacheCreationCostPerToken &&
    a.cacheCreation1hCostPerToken === b.cacheCreation1hCostPerToken
  );
}

function mergeSpeedRates(a: SpeedRates, b: SpeedRates): SpeedRates | null {
  const fast = a.fast ?? b.fast;
  const ultrafast = a.ultrafast ?? b.ultrafast;
  if (
    !sameTokenRates(a, b) ||
    !sameTokenRates(fast, b.fast ?? fast) ||
    !sameTokenRates(ultrafast, b.ultrafast ?? ultrafast)
  ) {
    return null;
  }
  return { ...a, fast, ultrafast };
}

function mergeContextTiers(
  a: readonly ContextTier[],
  b: readonly ContextTier[],
): readonly ContextTier[] | null {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  if (a.length !== b.length) return null;
  const merged: ContextTier[] = [];
  for (const [index, tier] of a.entries()) {
    const other = b[index]!;
    const rate = mergeSpeedRates(tier.rate, other.rate);
    if (tier.thresholdTokens !== other.thresholdTokens || rate === null) return null;
    merged.push({ thresholdTokens: tier.thresholdTokens, rate });
  }
  return merged;
}

function mergeAliasRate(a: ModelRate, b: ModelRate): ModelRate | null {
  const speeds = mergeSpeedRates(a, b);
  const contextTiers = mergeContextTiers(a.contextTiers, b.contextTiers);
  return speeds === null || contextTiers === null ? null : { ...speeds, contextTiers };
}

function promptTokens(totals: UsagePricingTotals): number {
  return totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens;
}

export function ratesForPrompt(
  rate: ModelRate,
  speed: UsagePricingSpeed,
  requestPromptTokens: number,
): TokenRates {
  const tier = rate.contextTiers.find((tier) => requestPromptTokens > tier.thresholdTokens)?.rate;
  if (speed === "standard") return tier ?? rate;
  return tier?.[speed] ?? rate[speed] ?? tier ?? rate;
}

function ratesAt(
  rate: ModelRate,
  speed: UsagePricingSpeed,
  totals: UsagePricingTotals,
  modelCalls?: number,
): TokenRates {
  return ratesForPrompt(rate, speed, promptTokens(totals) / Math.max(1, modelCalls ?? 1));
}

function normalizeRateKey(model: string): string {
  return model.trim().toLowerCase();
}

export function bareModelName(key: string): string {
  const slash = key.lastIndexOf("/");
  return slash === -1 ? key : key.slice(slash + 1);
}

function bedrockBaseModelName(key: string): string {
  return key.startsWith("anthropic.") ? key.slice("anthropic.".length) : key;
}

function stripVariantSuffix(key: string): string {
  const bracket = key.indexOf("[");
  return bracket === -1 ? key : key.slice(0, bracket);
}

const UNPRICEABLE_MODELS = new Set([
  "<synthetic>",
  "synthetic",
  "opus",
  "sonnet",
  "haiku",
  "fable",
]);

const resolvedRates = new WeakMap<RateTable, Map<string, ModelRate | null>>();

export function lookupRate(table: RateTable, model: string): ModelRate | null {
  let resolved = resolvedRates.get(table);
  if (resolved === undefined) {
    resolved = new Map();
    resolvedRates.set(table, resolved);
  }
  let rate = resolved.get(model);
  if (rate === undefined) {
    rate = resolveRate(table, model);
    resolved.set(model, rate);
  }
  return rate;
}

export function isUnlistedModel(table: RateTable, model: string): boolean {
  const bareName = bareModelName(stripVariantSuffix(normalizeRateKey(model)));
  return (
    bareName.length > 0 && !UNPRICEABLE_MODELS.has(bareName) && lookupRate(table, model) === null
  );
}

function resolveRate(table: RateTable, model: string): ModelRate | null {
  const key = stripVariantSuffix(normalizeRateKey(model));
  const bareName = bareModelName(key);
  if (bareName.length === 0 || UNPRICEABLE_MODELS.has(bareName)) return null;
  return table.get(key) ?? null;
}

export interface PricedRecord {
  readonly model: string;
  readonly rateModel?: string | undefined;
  readonly totals: UsagePricingTotals;
  readonly cacheCreation1hTokens?: number | undefined;
  readonly speed: UsagePricingSpeed;
  readonly modelCalls?: number | undefined;
  readonly reportedCostUsd: number | null;
}

function recordRate(table: RateTable, record: PricedRecord): ModelRate | null {
  const rate = record.rateModel === undefined ? null : lookupRate(table, record.rateModel);
  return rate ?? lookupRate(table, record.model);
}

export interface PricedUsage {
  readonly costUsd: number;
  readonly costSource: UsagePricingCostSource;
  readonly categoryCostUsd: UsagePricingCategoryCost | null;
  readonly speedPremiumUsd: number;
}

export interface PricedUsageWithSavings extends PricedUsage {
  readonly cacheSavingsUsd: number;
}

export function costByCategory(
  totals: UsagePricingTotals,
  rates: TokenRates,
  cacheCreation1hTokens = 0,
): UsagePricingCategoryCost {
  const oneHour = Math.min(cacheCreation1hTokens, totals.cacheCreationTokens);
  return {
    input: totals.uncachedInputTokens * rates.inputCostPerToken,
    cacheRead: totals.cachedInputTokens * rates.cacheReadCostPerToken,
    cacheWrite:
      (totals.cacheCreationTokens - oneHour) * rates.cacheCreationCostPerToken +
      oneHour * rates.cacheCreation1hCostPerToken,
    output: totals.outputTokens * rates.outputCostPerToken,
  };
}

export function sumCategoryCost(cost: UsagePricingCategoryCost): number {
  return cost.input + cost.cacheRead + cost.cacheWrite + cost.output;
}

export function cacheSavingsAt(totals: UsagePricingTotals, rates: TokenRates): number {
  return totals.cachedInputTokens * (rates.inputCostPerToken - rates.cacheReadCostPerToken);
}

export function priceUsageWithCacheSavings(
  table: RateTable,
  record: PricedRecord,
  overrides?: RateTable,
): PricedUsageWithSavings {
  const { model, totals, reportedCostUsd } = record;
  const override = overrides?.get(model.trim());
  const reported =
    override === undefined && reportedCostUsd !== null && Number.isFinite(reportedCostUsd)
      ? reportedCostUsd
      : null;
  const unsplit = (
    costUsd: number,
    costSource: UsagePricingCostSource,
    savings: number,
  ): PricedUsageWithSavings => ({
    costUsd,
    costSource,
    categoryCostUsd: null,
    speedPremiumUsd: 0,
    cacheSavingsUsd: savings,
  });
  const rate = override ?? recordRate(table, record);
  if (rate === null) {
    return reported === null ? unsplit(0, "unpriced", 0) : unsplit(reported, "providerReported", 0);
  }

  const effectiveRates = ratesAt(rate, record.speed, totals, record.modelCalls);
  const savings = cacheSavingsAt(totals, effectiveRates);
  const listCost = costByCategory(totals, effectiveRates, record.cacheCreation1hTokens ?? 0);
  const listCostUsd = sumCategoryCost(listCost);
  if (reported !== null && listCostUsd <= 0) return unsplit(reported, "providerReported", savings);
  const premiumUsd =
    record.speed === "standard"
      ? 0
      : listCostUsd -
        sumCategoryCost(
          costByCategory(
            totals,
            ratesAt(rate, "standard", totals, record.modelCalls),
            record.cacheCreation1hTokens ?? 0,
          ),
        );
  const scale = reported === null ? 1 : reported / listCostUsd;
  return {
    costUsd: reported ?? listCostUsd,
    costSource: reported === null ? "modelPriced" : "providerReported",
    categoryCostUsd: {
      input: listCost.input * scale,
      cacheRead: listCost.cacheRead * scale,
      cacheWrite: listCost.cacheWrite * scale,
      output: listCost.output * scale,
    },
    speedPremiumUsd: premiumUsd * scale,
    cacheSavingsUsd: savings,
  };
}

export function priceUsage(
  table: RateTable,
  record: PricedRecord,
  overrides?: RateTable,
): PricedUsage {
  const { cacheSavingsUsd: _savings, ...priced } = priceUsageWithCacheSavings(
    table,
    record,
    overrides,
  );
  return priced;
}

export function cacheSavingsUsd(
  table: RateTable,
  record: PricedRecord,
  overrides?: RateTable,
): number {
  const rate = overrides?.get(record.model.trim()) ?? recordRate(table, record);
  if (rate === null) return 0;
  return cacheSavingsAt(
    record.totals,
    ratesAt(rate, record.speed, record.totals, record.modelCalls),
  );
}
