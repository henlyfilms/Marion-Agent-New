import { join } from "node:path";
import { type ExternalSessionMessage, externalSessionId } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import {
  type ExternalSessionSource,
  lastMessages,
  message,
  type SourceSession,
  type SourceTranscript,
  timeOf,
  toolLine,
} from "./external-session-source";
import type { OpenFiles } from "./open-session-files";
import { fileStamp, jsonRecord, oneLine, readRows, realFolder, textOf } from "./session-files";

const STATE = "state_5.sqlite";
const HISTORY = "thread_history_1.sqlite";
const LOCKS = "thread-writer-locks";
const TITLE_LENGTH = 160;
const LIST_LIMIT = 200;
const ROWS_PER_MESSAGE = 12;

const THREADS_SQL = `
  SELECT id, cwd, title, name, preview, first_user_message, model, reasoning_effort, originator, source,
         created_at_ms, updated_at_ms
  FROM threads
  WHERE archived = 0 AND source NOT LIKE '{%' AND COALESCE(originator, '') NOT LIKE 'marion%'
  ORDER BY updated_at_ms DESC
  LIMIT ?`;

const ITEMS_SQL = `
  SELECT item_id, item_type, item_json, created_at_ms
  FROM thread_items
  WHERE thread_id = ? AND item_type IN
    ('userMessage', 'agentMessage', 'commandExecution', 'fileChange', 'mcpToolCall', 'webSearch', 'dynamicToolCall')
  ORDER BY rollout_ordinal DESC
  LIMIT ?`;

export class CodexExternalSessions implements ExternalSessionSource {
  readonly #home: string;

  constructor(home: string) {
    this.#home = home;
  }

  readonly available = async (): Promise<boolean> => (await fileStamp(join(this.#home, STATE))) !== null;

  readonly list = async (openFiles: OpenFiles): Promise<SourceSession[]> => {
    if (!(await this.available())) return [];
    const [working, locks] = await Promise.all([this.#workingThreads(), realFolder(join(this.#home, LOCKS))]);
    return readRows(join(this.#home, STATE), THREADS_SQL, LIST_LIMIT).flatMap((row) => {
      const nativeId = textOf(row.id);
      if (!nativeId) return [];
      const open = openFiles.has(join(locks, `${nativeId}.lock`));
      const title = textOf(row.name) ?? textOf(row.title) ?? textOf(row.preview) ?? textOf(row.first_user_message);
      return [
        {
          id: externalSessionId("codex", nativeId),
          nativeId,
          app: "codex" as const,
          origin: row.source === "vscode" ? ("desktop" as const) : ("terminal" as const),
          title: title ? oneLine(title, TITLE_LENGTH) : null,
          folder: textOf(row.cwd),
          model: textOf(row.model),
          status: open && working.has(nativeId) ? ("working" as const) : ("idle" as const),
          open,
          createdAt: timeOf(row.created_at_ms) ?? 0,
          updatedAt: timeOf(row.updated_at_ms) ?? 0,
          settings: { effort: textOf(row.reasoning_effort), permissionMode: null, home: null },
        },
      ];
    });
  };

  readonly read = async (session: SourceSession, limit: number): Promise<SourceTranscript> => {
    const rows = readRows(join(this.#home, HISTORY), ITEMS_SQL, session.nativeId, limit * ROWS_PER_MESSAGE);
    const messages = rows.reverse().flatMap((row) => codexMessage(row) ?? []);
    return lastMessages(messages, limit, rows.length < limit * ROWS_PER_MESSAGE);
  };

  async #workingThreads(): Promise<Set<string>> {
    if (!(await fileStamp(join(this.#home, HISTORY)))) return new Set();
    const rows = readRows(join(this.#home, HISTORY), "SELECT thread_id FROM thread_turns WHERE status = 'inProgress'");
    return new Set(rows.flatMap((row) => textOf(row.thread_id) ?? []));
  }
}

function codexMessage(row: DynamicRecord): ExternalSessionMessage | null {
  const id = textOf(row.item_id);
  const item = isString(row.item_json) ? jsonRecord(row.item_json) : null;
  if (!id || !item) return null;
  const at = timeOf(row.created_at_ms);
  if (row.item_type === "userMessage") {
    const parts = Array.isArray(item.content) ? item.content.filter(isDynamicRecord) : [];
    const text = parts
      .flatMap((part) => textOf(part.text) ?? [])
      .join("\n")
      .trim();
    return text ? message(id, "user", text, at) : null;
  }
  if (row.item_type === "agentMessage") {
    const text = textOf(item.text);
    return text ? message(id, "assistant", text, at) : null;
  }
  return message(id, "tool", codexTool(String(row.item_type), item), at);
}

function codexTool(type: string, item: DynamicRecord): string {
  if (type === "commandExecution") return toolLine("Command", textOf(item.command));
  if (type === "webSearch") return toolLine("Web search", textOf(item.query));
  if (type === "fileChange") {
    const changes = Array.isArray(item.changes) ? item.changes.filter(isDynamicRecord) : [];
    return toolLine("Edit", changes.flatMap((change) => textOf(change.path) ?? []).join(", "));
  }
  return toolLine([textOf(item.server), textOf(item.tool)].filter(Boolean).join(" ") || "Tool", null);
}
