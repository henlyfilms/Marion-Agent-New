import type { DatabaseSync } from "node:sqlite";
import {
  type AnalyticsProviderDay,
  type AnalyticsSkill,
  type AnalyticsTotals,
  addUsageSpend,
  analyticsDate,
  type ConversationWorkRun,
  decodeUsageTokens,
  emptyAnalyticsTotals,
  emptyUsageSpendTotals,
  type HostAnalytics,
  type HostAnalyticsInput,
  parseHostAnalyticsInput,
  type UsageSpend,
  type UsageSpendTotals,
  type UsageTokens,
} from "@marion/contracts/ipc";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import {
  type AssumedUsageBilling,
  assumedUsageBillingKind,
  type BilledUsagePrice,
  billedUsagePrice,
  isUsageBillingKind,
  type UsageBillingKind,
  type UsagePricingCategoryCost,
  usageTokenBreakdown,
} from "@marion/contracts/usage-pricing";
import { NO_USAGE_PRICE_SOURCES, type UsagePriceSources } from "../agent/usage-price-catalog";
import { priceUsageTokens } from "../agent/usage-pricing";
import {
  databaseRow,
  databaseRows,
  decodeConversationMessageJson,
  optionalNumberColumn,
  requiredStringColumn,
} from "./database-rows";

export const TOKEN_KEYS = ["uncachedInput", "cachedInput", "cacheCreation", "output"] as const;
const TIME_ZONE_OFFSET_STEP_MS = 15 * 60 * 1000;
const DAY_MS = 86400000;
const WORK_RUN_USAGE_PROVIDERS: Readonly<Record<string, string>> = { gemini: "antigravity" };
const WORK_RUN_ROWS_SQL = `
  SELECT thread.agent_id, message.message_json
  FROM projection_thread_messages AS message
  JOIN projection_threads AS thread ON thread.thread_id = message.thread_id
  WHERE message.item_type = 'work_run' AND message.created_at >= ? AND message.created_at < ?`;

function parsedWorkRun(json: string) {
  try {
    return decodeConversationMessageJson(json).workRun ?? null;
  } catch {
    return null;
  }
}

export function workRunUsageRow(agentId: string, run: ConversationWorkRun): DynamicRecord | null {
  const tokens = run.usage?.tokens;
  if (!tokens) return null;
  const usage: UsageTokens = {
    uncachedInput: tokens.input,
    cachedInput: tokens.cached,
    cacheCreation: tokens.cacheWrite,
    output: tokens.output,
  };
  const cost = run.usage?.costUsd;
  return {
    agent_id: agentId,
    record_id: `work-run:${run.id}`,
    session_id: `work-run:${run.id}`,
    turn_id: run.id,
    provider: WORK_RUN_USAGE_PROVIDERS[run.provider] ?? run.provider,
    model: run.model ?? "unknown",
    occurred_at: run.startedAt,
    tokens_json: JSON.stringify(usage),
    estimated_cost_usd: typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? cost : null,
    recorded_at: run.endedAt ?? run.startedAt,
  };
}

function readWorkRunUsageRows(
  connection: DatabaseSync,
  rangeStart: string,
  rangeEnd: string,
  agentId?: string,
): DynamicRecord[] {
  const createdFrom = new Date(Date.parse(rangeStart) - DAY_MS).toISOString();
  const rows = databaseRows(
    agentId
      ? connection.prepare(`${WORK_RUN_ROWS_SQL} AND thread.agent_id = ?`).all(createdFrom, rangeEnd, agentId)
      : connection.prepare(WORK_RUN_ROWS_SQL).all(createdFrom, rangeEnd),
  );
  const seen = new Set<string>();
  const usageRows: DynamicRecord[] = [];
  for (const row of rows) {
    const run = parsedWorkRun(requiredStringColumn(row, "message_json"));
    const usage = run ? workRunUsageRow(requiredStringColumn(row, "agent_id"), run) : null;
    if (!run || !usage || seen.has(run.id)) continue;
    if (run.startedAt < rangeStart || run.startedAt >= rangeEnd) continue;
    seen.add(run.id);
    usageRows.push(usage);
  }
  return usageRows;
}

export function usageCollectionStartedAt(connection: DatabaseSync): string {
  const row = databaseRow(connection.prepare("SELECT applied_at FROM schema_migrations WHERE version = 15").get());
  if (!row) throw new Error("Analytics schema is unavailable.");
  return requiredStringColumn(row, "applied_at");
}

export function readUsageReport(
  connection: DatabaseSync,
  raw: HostAnalyticsInput,
  sources: UsagePriceSources = NO_USAGE_PRICE_SOURCES,
  assumed: AssumedUsageBilling = {},
): HostAnalytics {
  const input = parseHostAnalyticsInput(raw);
  const rangeStart = new Date(Date.parse(input.startDate) - 86400000).toISOString();
  const rangeEnd = new Date(Date.parse(input.endDate) + 2 * 86400000).toISOString();
  const readRange = (table: string): DynamicRecord[] =>
    databaseRows(
      input.agentId
        ? connection
            .prepare(`SELECT * FROM ${table} WHERE agent_id = ? AND occurred_at >= ? AND occurred_at < ?`)
            .all(input.agentId, rangeStart, rangeEnd)
        : connection
            .prepare(`SELECT * FROM ${table} WHERE occurred_at >= ? AND occurred_at < ?`)
            .all(rangeStart, rangeEnd),
    );
  const dateOf = analyticsDates(input.timeZone);
  const records = [
    ...readRange("agent_usage_records"),
    ...readWorkRunUsageRows(connection, rangeStart, rangeEnd, input.agentId),
  ];
  const activity = readRange("agent_usage_activity");
  const totals = bucket();
  const days = new Map<string, Bucket>();
  for (
    let date = new Date(input.startDate);
    date.getTime() <= Date.parse(input.endDate);
    date.setUTCDate(date.getUTCDate() + 1)
  )
    days.set(date.toISOString().slice(0, 10), bucket());
  const models = new Map<string, { provider: string; model: string; bucket: Bucket }>();
  const agents = new Map<string, Bucket>();
  const providerDays = new Map<string, AnalyticsProviderDay>();
  const spend = new UsageSpendBuilder(
    input.timeZone,
    Date.parse(input.endDate) - Date.parse(input.startDate) <= HOURLY_RANGE_MS,
  );
  const turnBilling = new Map<string, UsageBillingKind>();
  let updatedAt: string | null = null;
  const since = input.since === undefined ? null : Date.parse(input.since);
  const inWindow = (occurred: string) => since === null || Date.parse(occurred) >= since;
  const targets = (row: DynamicRecord): { targets: Bucket[]; cell: AnalyticsProviderDay | null } => {
    const occurred = requiredStringColumn(row, "occurred_at");
    if (!inWindow(occurred)) return { targets: [], cell: null };
    const date = dateOf(occurred);
    const day = days.get(date);
    if (!day) return { targets: [], cell: null };
    const updated = typeof row.recorded_at === "string" ? row.recorded_at : occurred;
    if (!updatedAt || updated > updatedAt) updatedAt = updated;
    const provider = requiredStringColumn(row, "provider");
    const model = requiredStringColumn(row, "model");
    const key = JSON.stringify([provider, model]);
    let entry = models.get(key);
    if (!entry) {
      entry = { provider, model, bucket: bucket() };
      models.set(key, entry);
    }
    const agentId = requiredStringColumn(row, "agent_id");
    let agentEntry = agents.get(agentId);
    if (!agentEntry) {
      agentEntry = bucket();
      agents.set(agentId, agentEntry);
    }
    const cellKey = JSON.stringify([date, provider]);
    let cell = providerDays.get(cellKey);
    if (!cell) {
      cell = { date, provider, processedTokens: 0, cachedInput: null, estimatedCostUsd: null };
      providerDays.set(cellKey, cell);
    }
    return { targets: [totals, day, entry.bucket, agentEntry], cell };
  };
  for (const row of records) {
    const tokens = decodeUsageTokens(JSON.parse(requiredStringColumn(row, "tokens_json")));
    const scope = targets(row);
    if (scope.targets.length === 0) continue;
    const turn = JSON.stringify([row.agent_id, row.provider, row.session_id, row.turn_id]);
    const session = JSON.stringify([row.agent_id, row.provider, row.session_id]);
    const priced = recordPrice(row, tokens, sources, assumed);
    const cost = priced.costUsd;
    const billing = recordedBilling(row, assumed);
    turnBilling.set(JSON.stringify([row.agent_id, row.session_id, row.turn_id]), billing);
    spend.add(row, dateOf(requiredStringColumn(row, "occurred_at")), { tokens, ...priced, billing });
    const reported = TOKEN_KEYS.some((key) => tokens[key] !== null);
    const incomplete = TOKEN_KEYS.some((key) => tokens[key] === null);
    for (const target of scope.targets) {
      if (reported) target.usageTurns.add(turn);
      target.sessions.add(session);
      for (const key of TOKEN_KEYS) {
        if (tokens[key] !== null) target.values[key] = (target.values[key] ?? 0) + tokens[key];
      }
      target.values.processedTokens += processed(tokens);
      if (incomplete) target.values.incompleteRecords++;
      if (cost !== null) target.values.estimatedCostUsd = (target.values.estimatedCostUsd ?? 0) + cost;
      else target.values.unpricedRecords++;
    }
    const cell = scope.cell;
    if (cell) {
      cell.processedTokens += processed(tokens);
      if (tokens.cachedInput !== null) cell.cachedInput = (cell.cachedInput ?? 0) + tokens.cachedInput;
      if (cost !== null) cell.estimatedCostUsd = (cell.estimatedCostUsd ?? 0) + cost;
    }
  }
  for (const row of activity) {
    const scope = targets(row).targets;
    if (row.kind === "turn") {
      const turn = JSON.stringify([row.agent_id, row.provider, row.session_id, row.turn_id]);
      const session = JSON.stringify([row.agent_id, row.provider, row.session_id]);
      for (const target of scope) {
        target.turns.add(turn);
        target.sessions.add(session);
      }
    } else if (row.kind === "user") for (const target of scope) target.values.userMessages++;
    else for (const target of scope) target.values.assistantMessages++;
  }
  const summary = finish(totals);
  const skills = new Map<string, { row: AnalyticsSkill; agents: Set<string> }>();
  let skillTokens = 0;
  for (const row of readRange("agent_usage_skill_loads")) {
    const occurred = requiredStringColumn(row, "occurred_at");
    if (!days.has(dateOf(occurred)) || !inWindow(occurred)) continue;
    const name = requiredStringColumn(row, "skill");
    let entry = skills.get(name);
    if (!entry) {
      entry = {
        row: { skill: name, loads: 0, tokens: 0, estimatedCostUsd: null, agents: 0, share: 0 },
        agents: new Set(),
      };
      skills.set(name, entry);
    }
    entry.row.loads++;
    const loadTokens = optionalNumberColumn(row, "tokens");
    const tokens = loadTokens ?? 0;
    entry.row.tokens += tokens;
    skillTokens += tokens;
    const loadUsage = { uncachedInput: loadTokens, cachedInput: 0, cacheCreation: 0, output: 0 };
    const priced =
      loadTokens === null
        ? { costUsd: null, categories: null, cacheSavingsUsd: 0, estimated: false }
        : recordPrice(row, loadUsage, sources, assumed);
    const cost = priced.costUsd;
    if (cost !== null) entry.row.estimatedCostUsd = (entry.row.estimatedCostUsd ?? 0) + cost;
    spend.addSkill(name, {
      tokens: loadUsage,
      ...priced,
      billing: turnBilling.get(JSON.stringify([row.agent_id, row.session_id, row.turn_id])) ?? "unknown",
    });
    entry.agents.add(requiredStringColumn(row, "agent_id"));
  }
  return {
    ...input,
    collectionStartedAt: usageCollectionStartedAt(connection),
    updatedAt,
    totals: summary,
    daily: [...days].map(([date, item]) => ({ date, ...finish(item) })),
    models: [...models.values()]
      .map(({ provider, model, bucket: item }) => ({
        provider,
        model,
        ...finish(item),
        share: summary.processedTokens ? item.values.processedTokens / summary.processedTokens : 0,
      }))
      .sort((a, b) => b.processedTokens - a.processedTokens),
    agents: [...agents]
      .map(([agentId, item]) => ({
        agentId,
        ...finish(item),
        share: summary.processedTokens ? item.values.processedTokens / summary.processedTokens : 0,
      }))
      .sort((a, b) => b.processedTokens - a.processedTokens || a.agentId.localeCompare(b.agentId)),
    providerDaily: [...providerDays.values()].sort(
      (a, b) => a.date.localeCompare(b.date) || a.provider.localeCompare(b.provider),
    ),
    skills: [...skills.values()]
      .map(({ row, agents: loadedBy }) => ({
        ...row,
        agents: loadedBy.size,
        share: skillTokens ? row.tokens / skillTokens : 0,
      }))
      .sort((a, b) => b.tokens - a.tokens || b.loads - a.loads || a.skill.localeCompare(b.skill)),
    spend: spend.finish(),
  };
}
function analyticsDates(timeZone: string): (occurred: string) => string {
  const dates = new Map<number, string>();
  return (occurred) => {
    const time = Date.parse(occurred);
    const slot = Math.floor(time / TIME_ZONE_OFFSET_STEP_MS);
    const known = dates.get(slot);
    if (known !== undefined) return known;
    const date = analyticsDate(new Date(time), timeZone);
    dates.set(slot, date);
    return date;
  };
}
interface Bucket {
  values: AnalyticsTotals;
  sessions: Set<string>;
  turns: Set<string>;
  usageTurns: Set<string>;
}
function bucket(): Bucket {
  return { values: emptyAnalyticsTotals(), sessions: new Set(), turns: new Set(), usageTurns: new Set() };
}
function processed(tokens: UsageTokens): number {
  return usageTokenBreakdown({
    uncachedInputTokens: tokens.uncachedInput ?? 0,
    cachedInputTokens: tokens.cachedInput ?? 0,
    cacheCreationTokens: tokens.cacheCreation ?? 0,
    outputTokens: tokens.output ?? 0,
  }).processed;
}

const ESTIMATED_BASIS = '"estimated":[';

function scaledCategories(
  categories: UsagePricingCategoryCost,
  from: number,
  to: number,
): UsagePricingCategoryCost | null {
  if (!(from > 0)) return null;
  const scale = to / from;
  return {
    input: categories.input * scale,
    cacheRead: categories.cacheRead * scale,
    cacheWrite: categories.cacheWrite * scale,
    output: categories.output * scale,
  };
}

export function recordPrice(
  row: DynamicRecord,
  tokens: UsageTokens,
  sources: UsagePriceSources,
  assumed: AssumedUsageBilling = {},
): BilledUsagePrice {
  return billedUsagePrice(recordedBilling(row, assumed), listedRecordPrice(row, tokens, sources));
}

function listedRecordPrice(row: DynamicRecord, tokens: UsageTokens, sources: UsagePriceSources): BilledUsagePrice {
  const provider = requiredStringColumn(row, "provider");
  const model = requiredStringColumn(row, "model");
  const occurredAt = requiredStringColumn(row, "occurred_at");
  const override = priceUsageTokens(provider, model, tokens, null, null, occurredAt, sources, true);
  if (override)
    return {
      costUsd: override.cost,
      categories: override.categories,
      cacheSavingsUsd: override.cacheSavings,
      estimated: override.estimated,
    };
  const stored = optionalNumberColumn(row, "estimated_cost_usd");
  const priced = priceUsageTokens(provider, model, tokens, null, null, occurredAt, sources);
  if (stored === null)
    return priced
      ? {
          costUsd: priced.cost,
          categories: priced.categories,
          cacheSavingsUsd: priced.cacheSavings,
          estimated: priced.estimated,
        }
      : { costUsd: null, categories: null, cacheSavingsUsd: 0, estimated: false };
  const basis = typeof row.rate_basis === "string" ? row.rate_basis : "";
  return {
    costUsd: stored,
    categories: priced ? scaledCategories(priced.categories, priced.cost, stored) : null,
    cacheSavingsUsd: priced?.cacheSavings ?? 0,
    estimated: basis.includes(ESTIMATED_BASIS),
  };
}

export function recordedBilling(row: DynamicRecord, assumed: AssumedUsageBilling): UsageBillingKind {
  if (isUsageBillingKind(row.billing_mode) && row.billing_mode !== "unknown") return row.billing_mode;
  return assumedUsageBillingKind(requiredStringColumn(row, "provider"), requiredStringColumn(row, "model"), assumed);
}

const HOURLY_RANGE_MS = 31 * DAY_MS;
const HOUR_SLOT_MS = 15 * 60 * 1000;

function hourFormatter(timeZone: string): (occurred: string) => string {
  const format = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });
  const hours = new Map<number, string>();
  return (occurred) => {
    const time = Date.parse(occurred);
    const slot = Math.floor(time / HOUR_SLOT_MS);
    const known = hours.get(slot);
    if (known !== undefined) return known;
    const parts = format.formatToParts(new Date(slot * HOUR_SLOT_MS));
    const part = (type: string) => parts.find((value) => value.type === type)?.value ?? "00";
    const hour = `${part("year")}-${part("month")}-${part("day")}T${part("hour")}`;
    hours.set(slot, hour);
    return hour;
  };
}

type SpendEntry = Parameters<typeof addUsageSpend>[1];

class UsageSpendBuilder {
  readonly #totals = emptyUsageSpendTotals();
  readonly #providers = new Map<string, UsageSpendTotals & { provider: string }>();
  readonly #models = new Map<string, UsageSpendTotals & { provider: string; model: string }>();
  readonly #agents = new Map<string, UsageSpendTotals & { agentId: string }>();
  readonly #skills = new Map<string, UsageSpendTotals & { skill: string }>();
  readonly #days = new Map<string, UsageSpendTotals & { date: string }>();
  readonly #hours = new Map<string, UsageSpendTotals & { hour: string; provider: string }>();
  readonly #unpriced = new Map<string, { provider: string; model: string; processedTokens: number; records: number }>();
  readonly #hourOf: ((occurred: string) => string) | null;

  constructor(timeZone: string, hourly: boolean) {
    this.#hourOf = hourly ? hourFormatter(timeZone) : null;
  }

  add(row: DynamicRecord, date: string, entry: SpendEntry): void {
    const provider = requiredStringColumn(row, "provider");
    const model = requiredStringColumn(row, "model");
    const agentId = requiredStringColumn(row, "agent_id");
    addUsageSpend(this.#totals, entry);
    addUsageSpend(
      rowFor(this.#providers, provider, () => ({ provider })),
      entry,
    );
    addUsageSpend(
      rowFor(this.#models, JSON.stringify([provider, model]), () => ({ provider, model })),
      entry,
    );
    addUsageSpend(
      rowFor(this.#agents, agentId, () => ({ agentId })),
      entry,
    );
    addUsageSpend(
      rowFor(this.#days, date, () => ({ date })),
      entry,
    );
    if (this.#hourOf) {
      const hour = this.#hourOf(requiredStringColumn(row, "occurred_at"));
      addUsageSpend(
        rowFor(this.#hours, JSON.stringify([hour, provider]), () => ({ hour, provider })),
        entry,
      );
    }
    if (entry.costUsd !== null) return;
    const key = JSON.stringify([provider, model]);
    const unpriced = this.#unpriced.get(key) ?? { provider, model, processedTokens: 0, records: 0 };
    unpriced.processedTokens += processed(entry.tokens);
    unpriced.records += 1;
    this.#unpriced.set(key, unpriced);
  }

  addSkill(skill: string, entry: SpendEntry): void {
    addUsageSpend(
      rowFor(this.#skills, skill, () => ({ skill })),
      entry,
    );
  }

  finish(): UsageSpend {
    const byCost = <T extends UsageSpendTotals>(rows: Iterable<T>) =>
      [...rows].sort((a, b) => b.costUsd - a.costUsd || b.processedTokens - a.processedTokens);
    return {
      totals: this.#totals,
      unpriced: [...this.#unpriced.values()].sort((a, b) => b.processedTokens - a.processedTokens),
      providers: byCost(this.#providers.values()),
      models: byCost(this.#models.values()),
      agents: byCost(this.#agents.values()),
      skills: byCost(this.#skills.values()),
      days: [...this.#days.values()].sort((a, b) => a.date.localeCompare(b.date)),
      hours: [...this.#hours.values()].sort(
        (a, b) => a.hour.localeCompare(b.hour) || a.provider.localeCompare(b.provider),
      ),
    };
  }
}

function rowFor<T extends object>(rows: Map<string, UsageSpendTotals & T>, key: string, identity: () => T) {
  let row = rows.get(key);
  if (!row) {
    row = { ...emptyUsageSpendTotals(), ...identity() };
    rows.set(key, row);
  }
  return row;
}
function finish(item: Bucket): AnalyticsTotals {
  return {
    ...item.values,
    sessions: item.sessions.size,
    turns: item.turns.size,
    missingUsageTurns: [...item.turns].filter((turn) => !item.usageTurns.has(turn)).length,
  };
}
