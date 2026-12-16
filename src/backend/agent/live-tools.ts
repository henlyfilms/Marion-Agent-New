import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import {
  type AgentEvent,
  type AgentRuntimeTurnProgress,
  LIVE_TOOL_COMMAND_LIMIT,
  LIVE_TOOL_ID_LIMIT,
  LIVE_TOOL_OUTPUT_LIMIT,
  type LiveToolProgress,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isString } from "@marion/contracts/runtime-values";
import { getRecord, getString, isRecord, type ThreadItem } from "../protocol";
import { isToolItem, toolCallName, toolFailed } from "./thread-items";

const LIVE_TOOL_EMIT_INTERVAL_MS = 250;
const TURN_LIMIT = 64;
const RAW_OUTPUT_LIMIT = LIVE_TOOL_OUTPUT_LIMIT * 2;
const OUTPUT_KEYS = ["aggregatedOutput", "output", "stdout", "result", "stderr", "error", "content", "text"] as const;
const TARGET_KEYS = ["file_path", "path", "pattern", "query", "url", "description"] as const;

type TurnProgressEvent = Extract<AgentEvent, { type: "turn-progress" }>;

interface ToolState {
  id: string;
  startedAt: string;
  command: string;
  output: string;
  status: LiveToolProgress["status"];
}

interface TurnState {
  agentId: string;
  threadId: string;
  turnId: string;
  detail: string;
  activity: string | null;
  tool: ToolState | null;
  lastEmit: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export interface LiveToolsOptions {
  redact: (text: string) => string;
  emit: (event: TurnProgressEvent) => void;
  running: (turnId: string) => boolean;
  now?: () => number;
}

function outputText(value: unknown, depth = 0): string | null {
  if (depth > 4) return null;
  if (isString(value)) return value === "" ? null : value;
  if (Array.isArray(value)) {
    const parts = value.map((entry) => outputText(entry, depth + 1)).filter(isString);
    return parts.length > 0 ? parts.join("\n") : null;
  }
  if (!isRecord(value)) return null;
  for (const key of OUTPUT_KEYS) {
    const text = outputText(value[key], depth + 1);
    if (text) return text;
  }
  return null;
}

function argumentRecord(item: ThreadItem): DynamicRecord | null {
  return getRecord(item, "arguments") ?? getRecord(item, "input");
}

function liveToolCommand(item: ThreadItem): string {
  const direct = getString(item, "command");
  if (direct) return direct;
  const args = argumentRecord(item);
  const command = args?.command;
  if (isString(command) && command.trim()) return command;
  if (Array.isArray(command) && command.every(isString)) return command.join(" ");
  const name = toolCallName(item) ?? getString(item, "title") ?? item.type;
  const target = TARGET_KEYS.map((key) => getString(item, key) ?? getString(args, key)).find(
    (value): value is string => value !== null && value.trim() !== "",
  );
  return target ? `${name} ${target}` : name;
}

function liveToolOutput(item: ThreadItem): string | null {
  for (const key of OUTPUT_KEYS) {
    const text = outputText(item[key]);
    if (text) return text;
  }
  return null;
}

function tail(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return text.slice(-limit).replace(/^[\uDC00-\uDFFF]/u, "");
}

function head(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/u, "")}…`;
}

export class LiveTools {
  readonly #turns = new Map<string, TurnState>();
  readonly #options: LiveToolsOptions;

  constructor(options: LiveToolsOptions) {
    this.#options = options;
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  #turn(agentId: string, threadId: string, turnId: string): TurnState {
    const known = this.#turns.get(turnId);
    if (known) return known;
    const state: TurnState = {
      agentId,
      threadId,
      turnId,
      detail: "",
      activity: null,
      tool: null,
      lastEmit: 0,
      timer: null,
    };
    this.#turns.set(turnId, state);
    for (const [id, stale] of this.#turns) {
      if (this.#turns.size <= TURN_LIMIT) break;
      if (stale.timer) clearTimeout(stale.timer);
      this.#turns.delete(id);
    }
    return state;
  }

  observeItem(agentId: string, threadId: string, turnId: string, item: ThreadItem, completed: boolean): void {
    if (!isToolItem(item) || !isString(item.id) || item.id === "") return;
    const state = this.#turn(agentId, threadId, turnId);
    const id = item.id.slice(0, LIVE_TOOL_ID_LIMIT);
    const current = state.tool?.id === id ? state.tool : null;
    if (!current && completed && state.tool && state.tool.status === "running") return;
    const output = liveToolOutput(item);
    state.tool = {
      id,
      startedAt: current?.startedAt ?? new Date(this.#now()).toISOString(),
      command: liveToolCommand(item),
      output: output === null ? (current?.output ?? "") : tail(output, RAW_OUTPUT_LIMIT),
      status: completed ? (toolFailed(item) ? "failed" : "done") : "running",
    };
  }

  outputDelta(params: unknown): void {
    const turnId = getString(params, "turnId");
    const itemId = getString(params, "itemId");
    const delta = getString(params, "delta");
    if (!turnId || !itemId || !delta) return;
    const state = this.#turns.get(turnId);
    const tool = state?.tool;
    if (!state || !tool || tool.id !== itemId.slice(0, LIVE_TOOL_ID_LIMIT) || tool.status !== "running") return;
    tool.output = tail(tool.output + delta, RAW_OUTPUT_LIMIT);
    this.#schedule(state);
  }

  progress(
    agentId: string,
    threadId: string,
    turnId: string,
    detail: string,
    activity: string | null,
  ): LiveToolProgress | undefined {
    const state = this.#turn(agentId, threadId, turnId);
    state.detail = detail;
    state.activity = activity;
    state.lastEmit = this.#now();
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    return this.#view(state.tool);
  }

  snapshot(agentIds: ReadonlySet<string>): AgentRuntimeTurnProgress[] {
    const byAgent = new Map<string, AgentRuntimeTurnProgress>();
    for (const state of this.#turns.values()) {
      if (!agentIds.has(state.agentId) || !state.detail || !this.#options.running(state.turnId)) continue;
      const tool = this.#view(state.tool);
      byAgent.set(state.agentId, {
        agentId: state.agentId,
        threadId: state.threadId,
        turnId: state.turnId,
        detail: head(state.detail, INPUT_LIMITS.promptQuestion),
        ...(state.activity ? { activity: state.activity } : {}),
        ...(tool ? { tool } : {}),
      });
    }
    return [...byAgent.values()];
  }

  #schedule(state: TurnState): void {
    if (state.timer) return;
    const wait = state.lastEmit + LIVE_TOOL_EMIT_INTERVAL_MS - this.#now();
    if (wait <= 0) {
      this.#flush(state);
      return;
    }
    state.timer = setTimeout(() => {
      state.timer = null;
      this.#flush(state);
    }, wait);
  }

  #flush(state: TurnState): void {
    if (!state.detail || !this.#options.running(state.turnId) || this.#turns.get(state.turnId) !== state) return;
    const tool = this.#view(state.tool);
    if (!tool) return;
    state.lastEmit = this.#now();
    this.#options.emit({
      type: "turn-progress",
      agentId: state.agentId,
      threadId: state.threadId,
      turnId: state.turnId,
      detail: head(state.detail, INPUT_LIMITS.promptQuestion),
      running: true,
      ...(state.activity ? { activity: state.activity } : {}),
      tool,
    });
  }

  #view(tool: ToolState | null): LiveToolProgress | undefined {
    if (!tool) return undefined;
    const redact = this.#options.redact;
    return {
      id: tool.id,
      startedAt: tool.startedAt,
      command: head(redact(tool.command).trim(), LIVE_TOOL_COMMAND_LIMIT),
      output: tail(redact(tool.output), LIVE_TOOL_OUTPUT_LIMIT).trimEnd(),
      status: tool.status,
    };
  }
}
