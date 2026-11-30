import type {
  ConversationWorkRunContext,
  ConversationWorkRunLimit,
  ConversationWorkRunLimitKind,
  ConversationWorkRunTokens,
  ConversationWorkRunUsage,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import type { CoderProvider } from "./coder-relay-rules";

export const TASK_TOKEN_BUDGET = 2_000_000;
const WEIGHTS = { input: 1, cached: 0.1, cacheWrite: 1.25, output: 5 } as const;
const ONE_MILLION_WINDOW = 1_000_000;
const SUBAGENT_LIMIT = 999;

export interface CoderUsageReading {
  model: string | null;
  context: ConversationWorkRunContext | null;
  usage: ConversationWorkRunUsage;
}

interface TokenShape {
  cachedIncluded: boolean;
  reasoningSeparate?: boolean;
}

const EMPTY_TOKENS: ConversationWorkRunTokens = { input: 0, cached: 0, cacheWrite: 0, output: 0, reasoning: 0 };

function finite(...values: unknown[]): number | undefined {
  for (const value of values) if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  return undefined;
}

function count(...values: unknown[]): number | undefined {
  const value = finite(...values);
  return value === undefined ? undefined : Math.round(value);
}

function record(value: unknown): DynamicRecord | undefined {
  return isDynamicRecord(value) ? value : undefined;
}

export function tokenBag(source: unknown, shape: TokenShape): ConversationWorkRunTokens | undefined {
  const bag = record(source);
  if (!bag) return undefined;
  const input = count(bag.input_tokens, bag.inputTokens, bag.prompt_tokens, bag.promptTokenCount, bag.prompt);
  const output = count(
    bag.output_tokens,
    bag.outputTokens,
    bag.completion_tokens,
    bag.candidatesTokenCount,
    bag.candidates,
  );
  if (input === undefined && output === undefined) return undefined;
  const cached =
    count(
      bag.cache_read_input_tokens,
      bag.cacheReadInputTokens,
      bag.cachedInputTokens,
      bag.cached_input_tokens,
      bag.cachedContentTokenCount,
      bag.cached,
    ) ?? 0;
  const cacheWrite = count(bag.cache_creation_input_tokens, bag.cacheCreationInputTokens) ?? 0;
  const reasoning =
    count(
      bag.reasoning_output_tokens,
      bag.reasoningOutputTokens,
      bag.thoughtsTokenCount,
      bag.thoughts_tokens,
      bag.thoughts,
    ) ?? 0;
  const shownOutput = (output ?? 0) + (shape.reasoningSeparate ? reasoning : 0);
  const fresh = shape.cachedIncluded ? Math.max(0, (input ?? 0) - cached) : (input ?? 0);
  return { input: fresh, cached, cacheWrite, output: shownOutput, reasoning };
}

function addTokens(left: ConversationWorkRunTokens, right: ConversationWorkRunTokens): ConversationWorkRunTokens {
  return {
    input: left.input + right.input,
    cached: left.cached + right.cached,
    cacheWrite: left.cacheWrite + right.cacheWrite,
    output: left.output + right.output,
    reasoning: left.reasoning + right.reasoning,
  };
}

function tokenSum(tokens: ConversationWorkRunTokens): number {
  return tokens.input + tokens.cached + tokens.cacheWrite + tokens.output;
}

function clampPercent(value: number): number {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
}

export function tokenIntensity(tokens: ConversationWorkRunTokens): number {
  const weighted =
    tokens.input * WEIGHTS.input +
    tokens.cached * WEIGHTS.cached +
    tokens.cacheWrite * WEIGHTS.cacheWrite +
    tokens.output * WEIGHTS.output;
  return clampPercent((weighted / TASK_TOKEN_BUDGET) * 100);
}

const CLAUDE_LIMIT_KINDS: Readonly<Record<string, ConversationWorkRunLimitKind>> = {
  five_hour: "five-hour",
  seven_day: "weekly",
  seven_day_opus: "weekly-opus",
  seven_day_sonnet: "weekly-sonnet",
};

function minutesKind(minutes: number | undefined): ConversationWorkRunLimitKind {
  if (minutes === 300) return "five-hour";
  return minutes === 10_080 ? "weekly" : "other";
}

function resetMs(value: unknown): number | null {
  const seconds = count(value);
  if (!seconds) return null;
  return seconds < 1e12 ? seconds * 1000 : seconds;
}

interface LimitReading extends ConversationWorkRunLimit {
  readings: number;
}

export class CoderUsageMeter {
  readonly #provider: CoderProvider;
  #model: string | null;
  #running: ConversationWorkRunTokens = EMPTY_TOKENS;
  #final: ConversationWorkRunTokens | undefined;
  readonly #calls = new Map<string, ConversationWorkRunTokens>();
  readonly #turns: ConversationWorkRunTokens[] = [];
  readonly #subagents = new Set<string>();
  readonly #limits = new Map<string, LimitReading>();
  #contextTokens: number | undefined;
  #contextWindow: number | undefined;
  #cost: number | undefined;
  #lastTop: string | undefined;
  #seen = false;

  constructor(provider: CoderProvider, model: string | null) {
    this.#provider = provider;
    this.#model = model;
  }

  feed(line: unknown): boolean {
    const message = record(line);
    if (!message) return false;
    const changed =
      this.#provider === "claude"
        ? this.#claude(message)
        : this.#provider === "codex"
          ? this.#codex(message)
          : this.#gemini(message);
    if (changed) this.#seen = true;
    return changed;
  }

  reading(): CoderUsageReading | null {
    if (!this.#seen) return null;
    const tokens = this.#final ?? this.#running;
    const window = this.#contextWindow ?? this.#knownWindow();
    const used = this.#contextTokens;
    const limits = [...this.#limits.values()];
    const moved = limits
      .filter((limit) => limit.readings > 1)
      .toSorted((a, b) => b.usedPercent - b.startPercent - (a.usedPercent - a.startPercent))[0];
    const shown = moved ?? limits.toSorted((a, b) => b.usedPercent - a.usedPercent)[0];
    return {
      model: this.#model,
      context: used !== undefined && used > 0 && window !== undefined ? { used: Math.min(used, window), window } : null,
      usage: {
        tokens: { ...tokens },
        costUsd: this.#cost ?? null,
        limit: shown
          ? {
              kind: shown.kind,
              startPercent: shown.startPercent,
              usedPercent: shown.usedPercent,
              resetsAt: shown.resetsAt,
            }
          : null,
        taskPercent: moved ? clampPercent(moved.usedPercent - moved.startPercent) : tokenIntensity(tokens),
        taskBasis: moved ? "limit" : "tokens",
        sessions: 1 + Math.min(this.#subagents.size, SUBAGENT_LIMIT),
        contextTokens: used ?? null,
      },
    };
  }

  #knownWindow(): number | undefined {
    if (this.#provider === "claude" && this.#model !== null && /\[1m\]|-1m\b/iu.test(this.#model))
      return ONE_MILLION_WINDOW;
    return undefined;
  }

  #limit(id: string, kind: ConversationWorkRunLimitKind, percent: number | undefined, resetsAt: number | null) {
    if (percent === undefined) return false;
    const used = clampPercent(percent);
    const known = this.#limits.get(id);
    const reset = known && resetsAt !== null && known.resetsAt !== null && resetsAt !== known.resetsAt;
    if (!known || (reset && used < known.usedPercent)) {
      this.#limits.set(id, { kind, startPercent: used, usedPercent: used, resetsAt, readings: 1 });
      return true;
    }
    this.#limits.set(id, {
      ...known,
      usedPercent: used,
      readings: known.readings + 1,
      resetsAt: resetsAt ?? known.resetsAt,
    });
    return true;
  }

  #sumCalls(): void {
    this.#running = [...this.#calls.values()].reduce(addTokens, EMPTY_TOKENS);
  }

  #claude(message: DynamicRecord): boolean {
    if (message.type === "system" && message.subtype === "init" && isString(message.model)) {
      this.#model = message.model;
      return false;
    }
    const parent = isString(message.parent_tool_use_id) ? message.parent_tool_use_id : null;
    if (parent !== null) this.#subagents.add(parent);
    const body = record(message.message);
    if (message.type === "assistant" && body?.usage !== undefined) {
      const bag = tokenBag(body.usage, { cachedIncluded: false });
      if (!bag) return false;
      const id = isString(body.id) ? body.id : isString(message.uuid) ? message.uuid : String(this.#calls.size);
      const older = this.#calls.has(id) && id !== this.#lastTop;
      this.#calls.set(id, bag);
      this.#sumCalls();
      if (parent === null && !older) {
        this.#contextTokens = tokenSum(bag);
        this.#lastTop = id;
      }
      return true;
    }
    if (message.type === "result") return this.#claudeResult(message);
    if (message.type === "rate_limit_event") {
      const info = record(message.rate_limit_info) ?? {};
      const utilization = finite(info.utilization);
      const percent =
        utilization === undefined
          ? finite(info.usedPercent, info.used_percent)
          : utilization <= 1
            ? utilization * 100
            : utilization;
      const type = isString(info.rateLimitType)
        ? info.rateLimitType
        : isString(info.rate_limit_type)
          ? info.rate_limit_type
          : "usage";
      return this.#limit(
        `claude:${type}`,
        CLAUDE_LIMIT_KINDS[type] ?? "other",
        percent,
        resetMs(info.resetsAt ?? info.resets_at),
      );
    }
    return false;
  }

  #claudeResult(message: DynamicRecord): boolean {
    let changed = false;
    const models = Object.entries(record(message.modelUsage) ?? {});
    const bags = models
      .map(([, entry]) => tokenBag(entry, { cachedIncluded: false }))
      .filter((bag): bag is ConversationWorkRunTokens => bag !== undefined);
    const total =
      bags.length > 0 ? bags.reduce(addTokens, EMPTY_TOKENS) : tokenBag(message.usage, { cachedIncluded: false });
    if (total) {
      this.#final = { ...total, reasoning: Math.max(total.reasoning, this.#running.reasoning) };
      changed = true;
    }
    const cost = typeof message.total_cost_usd === "number" ? message.total_cost_usd : message.cost_usd;
    if (typeof cost === "number" && Number.isFinite(cost) && cost >= 0) {
      this.#cost = cost;
      changed = true;
    }
    const model = this.#model;
    const main =
      (model === null ? undefined : models.find(([id]) => id.startsWith(model.replace(/\[.*$/u, "")))) ??
      models.toSorted(
        (left, right) => (count(record(right[1])?.outputTokens) ?? 0) - (count(record(left[1])?.outputTokens) ?? 0),
      )[0];
    if (main && model === null) this.#model = main[0];
    const window = count(record(main?.[1])?.contextWindow);
    if (window) {
      this.#contextWindow = window;
      changed = true;
    }
    return changed;
  }

  #codex(message: DynamicRecord): boolean {
    if (message.type === "turn.completed") {
      const bag = tokenBag(message.usage, { cachedIncluded: true });
      if (!bag) return false;
      this.#turns.push(bag);
      this.#final = this.#turns.reduce(addTokens, EMPTY_TOKENS);
      return true;
    }
    const item = record(message.item);
    if (message.type === "item.started" && item?.type === "collab_tool_call" && isString(item.id)) {
      this.#subagents.add(item.id);
      return true;
    }
    const params = record(message.params) ?? {};
    if (message.method === "thread/tokenUsage/updated") {
      const usage = record(params.tokenUsage) ?? {};
      const total = tokenBag(usage.total, { cachedIncluded: true });
      const last = tokenBag(usage.last, { cachedIncluded: true });
      const window = count(usage.modelContextWindow, usage.model_context_window);
      if (!total && !last && !window) return false;
      if (total) this.#final = total;
      if (last) this.#contextTokens = count(record(usage.last)?.totalTokens) ?? tokenSum(last);
      if (window) this.#contextWindow = window;
      return true;
    }
    if (message.method === "account/rateLimits/updated") {
      const limits = record(params.rateLimits) ?? params;
      let changed = false;
      for (const key of ["primary", "secondary"] as const) {
        const window = record(limits[key]);
        if (!window) continue;
        changed =
          this.#limit(
            `codex:${key}`,
            minutesKind(count(window.windowDurationMins)),
            finite(window.usedPercent),
            resetMs(window.resetsAt),
          ) || changed;
      }
      return changed;
    }
    return false;
  }

  #gemini(message: DynamicRecord): boolean {
    const shape = { cachedIncluded: true, reasoningSeparate: true };
    const stats = record(message.stats);
    const models = record(stats?.models);
    if (models) {
      const entries = Object.entries(models);
      const bags = entries
        .map(([, entry]) => tokenBag(record(entry)?.tokens, shape))
        .filter((bag): bag is ConversationWorkRunTokens => bag !== undefined);
      if (bags.length === 0) return false;
      this.#final = bags.reduce(addTokens, EMPTY_TOKENS);
      if (this.#model === null && entries[0]) this.#model = entries[0][0];
      return true;
    }
    const update = record(message.update) ?? message;
    if (update.sessionUpdate === "usage_update") {
      const used = count(update.used);
      if (used === undefined) return false;
      this.#contextTokens = used;
      const size = count(update.size);
      if (size) this.#contextWindow = size;
      const cost = record(update.cost);
      const amount = finite(cost?.amount);
      if (amount !== undefined && (cost?.currency === undefined || cost.currency === "USD")) this.#cost = amount;
      return true;
    }
    const bag = tokenBag(message.usageMetadata ?? message.usage, shape);
    if (!bag) return false;
    this.#calls.set(String(this.#calls.size), bag);
    this.#sumCalls();
    this.#contextTokens = tokenSum(bag);
    return true;
  }
}

export function coderUsageFromLines(
  provider: CoderProvider,
  model: string | null,
  lines: readonly unknown[],
): CoderUsageReading | null {
  const meter = new CoderUsageMeter(provider, model);
  for (const line of lines) meter.feed(line);
  return meter.reading();
}
