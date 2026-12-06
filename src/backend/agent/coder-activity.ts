import {
  type ConversationWorkRunActivity,
  type ConversationWorkRunActivityKind,
  type ConversationWorkRunActivityStatus,
  WORK_RUN_ACTIVITY_DETAIL_LIMIT,
  WORK_RUN_ACTIVITY_LIMIT,
  workRunText,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import type { CoderProvider } from "./coder-relay-rules";

const CLAUDE_TOOL_KINDS: Readonly<Record<string, ConversationWorkRunActivityKind>> = {
  Bash: "command",
  BashOutput: "command",
  KillBash: "command",
  KillShell: "command",
  Monitor: "command",
  Read: "read",
  NotebookRead: "read",
  Edit: "edit",
  MultiEdit: "edit",
  Write: "edit",
  NotebookEdit: "edit",
  Glob: "search",
  Grep: "search",
  LS: "search",
  WebFetch: "web",
  WebSearch: "web",
  Task: "agent",
  Agent: "agent",
  TodoWrite: "plan",
};

const CODEX_ITEM_KINDS: Readonly<Record<string, ConversationWorkRunActivityKind>> = {
  command_execution: "command",
  file_change: "edit",
  web_search: "web",
  mcp_tool_call: "other",
  todo_list: "plan",
  collab_tool_call: "agent",
};

function text(value: unknown): string | undefined {
  return isString(value) && value.trim() !== "" ? value : undefined;
}

function shortPath(value: unknown): string | undefined {
  const path = text(value);
  if (!path) return undefined;
  const parts = path.split(/[\\/]/u).filter((part) => part !== "");
  return parts.slice(-2).join("/") || path;
}

function firstLine(value: unknown): string | undefined {
  return text(value)
    ?.split("\n")
    .find((line) => line.trim() !== "");
}

function claudeToolDetail(name: string, input: DynamicRecord): string {
  switch (CLAUDE_TOOL_KINDS[name]) {
    case "command":
      return text(input.description) ?? firstLine(input.command) ?? name;
    case "read":
    case "edit":
      return shortPath(input.file_path ?? input.notebook_path ?? input.path) ?? name;
    case "search":
      return text(input.pattern) ?? shortPath(input.path) ?? name;
    case "web":
      return text(input.query) ?? text(input.url) ?? name;
    case "agent":
      return text(input.description) ?? firstLine(input.prompt) ?? name;
    case "plan":
      return "";
    default:
      return name.startsWith("mcp__") ? name.slice(5).replace("__", ".") : name;
  }
}

function codexItemDetail(item: DynamicRecord): string {
  switch (item.type) {
    case "command_execution":
      return firstLine(item.command) ?? "";
    case "file_change": {
      const changes = Array.isArray(item.changes) ? item.changes.filter(isDynamicRecord) : [];
      return changes
        .map((change) => shortPath(change.path))
        .filter((path): path is string => path !== undefined)
        .join(", ");
    }
    case "web_search":
      return text(item.query) ?? "";
    case "mcp_tool_call":
      return [text(item.server), text(item.tool)].filter(Boolean).join(".");
    default:
      return "";
  }
}

function codexItemFailed(item: DynamicRecord): boolean {
  if (item.status === "failed" || item.status === "declined") return true;
  return typeof item.exit_code === "number" && item.exit_code !== 0;
}

export class CoderActivityFeed {
  readonly #provider: CoderProvider;
  #entries: ConversationWorkRunActivity[] = [];
  #sequence = 0;

  constructor(provider: CoderProvider) {
    this.#provider = provider;
  }

  entries(): readonly ConversationWorkRunActivity[] {
    return this.#entries;
  }

  feed(value: unknown): boolean {
    if (!isDynamicRecord(value)) return false;
    if (this.#provider === "claude") return this.#feedClaude(value);
    if (this.#provider === "codex") return this.#feedCodex(value);
    return false;
  }

  #add(id: string, kind: ConversationWorkRunActivityKind, detail: string, status: ConversationWorkRunActivityStatus) {
    const entry = { id, kind, detail: workRunText(detail, WORK_RUN_ACTIVITY_DETAIL_LIMIT), status };
    const index = this.#entries.findIndex((candidate) => candidate.id === id);
    if (index >= 0) {
      this.#entries = this.#entries.with(index, entry);
      return;
    }
    this.#entries = [...this.#entries, entry].slice(-WORK_RUN_ACTIVITY_LIMIT);
  }

  #note(detail: string): boolean {
    const shown = workRunText(detail, WORK_RUN_ACTIVITY_DETAIL_LIMIT);
    if (shown === "") return false;
    this.#sequence += 1;
    this.#add(`note-${this.#sequence}`, "note", shown, "done");
    return true;
  }

  #settle(id: string, failed: boolean): boolean {
    const index = this.#entries.findIndex((candidate) => candidate.id === id);
    const entry = this.#entries[index];
    if (!entry) return false;
    const status = failed ? "failed" : "done";
    if (entry.status === status) return false;
    this.#entries = this.#entries.with(index, { ...entry, status });
    return true;
  }

  #feedClaude(line: DynamicRecord): boolean {
    if (line.parent_tool_use_id !== undefined && line.parent_tool_use_id !== null) return false;
    const message = isDynamicRecord(line.message) ? line.message : undefined;
    const content = Array.isArray(message?.content) ? message.content.filter(isDynamicRecord) : [];
    let changed = false;
    if (line.type === "assistant") {
      for (const block of content) {
        if (block.type === "text" && isString(block.text)) changed = this.#note(block.text) || changed;
        if (block.type === "tool_use" && isString(block.id) && isString(block.name)) {
          const input = isDynamicRecord(block.input) ? block.input : {};
          this.#add(
            `tool-${block.id}`,
            CLAUDE_TOOL_KINDS[block.name] ?? "other",
            claudeToolDetail(block.name, input),
            "running",
          );
          changed = true;
        }
      }
    }
    if (line.type === "user") {
      for (const block of content) {
        if (block.type === "tool_result" && isString(block.tool_use_id))
          changed = this.#settle(`tool-${block.tool_use_id}`, block.is_error === true) || changed;
      }
    }
    return changed;
  }

  #feedCodex(line: DynamicRecord): boolean {
    const item = isDynamicRecord(line.item) ? line.item : undefined;
    if (line.type === "error" || line.type === "turn.failed") {
      const error = isDynamicRecord(line.error) ? line.error.message : line.message;
      const detail = text(error);
      if (!detail) return false;
      this.#sequence += 1;
      this.#add(`error-${this.#sequence}`, "other", detail, "failed");
      return true;
    }
    if (!item || !isString(item.id) || !isString(item.type)) return false;
    if (item.type === "agent_message")
      return line.type === "item.completed" && isString(item.text) && this.#note(item.text);
    const kind = CODEX_ITEM_KINDS[item.type];
    if (!kind) return false;
    const id = `item-${item.id}`;
    if (line.type === "item.started") {
      this.#add(id, kind, codexItemDetail(item), "running");
      return true;
    }
    if (line.type !== "item.completed") return false;
    const status = codexItemFailed(item) ? "failed" : "done";
    this.#add(id, kind, codexItemDetail(item), status);
    return true;
  }
}

export function coderActivityFromLines(
  provider: CoderProvider,
  lines: readonly unknown[],
): readonly ConversationWorkRunActivity[] {
  const feed = new CoderActivityFeed(provider);
  for (const line of lines) feed.feed(line);
  return feed.entries();
}
