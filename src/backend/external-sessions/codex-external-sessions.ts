import { join } from "node:path";
import { externalSessionId, parseExternalSessionId } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord } from "@marion/contracts/runtime-values";
import { addCodexItem } from "./codex-transcript";
import {
  type ExternalSessionSource,
  type SourceSession,
  type SourceTranscript,
  timeOf,
} from "./external-session-source";
import type { OpenFiles } from "./open-session-files";
import { databaseStamp, fileStamp, jsonRecord, oneLine, readRows, realFolder, textOf } from "./session-files";
import { TranscriptBuilder } from "./transcript-builder";

const STATE = "state_5.sqlite";
const HISTORY = "thread_history_1.sqlite";
const LOCKS = "thread-writer-locks";
const TITLE_LENGTH = 160;
const ROWS_PER_MESSAGE = 6;
const MAXIMUM_ROWS = 20_000;

const THREADS_SQL = `
  SELECT id, cwd, SUBSTR(title, 1, 1000) AS title, SUBSTR(name, 1, 1000) AS name,
         SUBSTR(preview, 1, 1000) AS preview, SUBSTR(first_user_message, 1, 1000) AS first_user_message,
         model, reasoning_effort, source, archived, created_at_ms, updated_at_ms
  FROM threads
  WHERE COALESCE(originator, '') NOT LIKE 'marion%' AND (source NOT LIKE '{%' OR source LIKE '%"parent_thread_id"%')`;

const ITEMS_SQL = `
  SELECT turn_id, item_id, item_type, item_json, created_at_ms
  FROM thread_items
  WHERE thread_id = ?
  ORDER BY rollout_ordinal DESC
  LIMIT ?`;

export class CodexExternalSessions implements ExternalSessionSource {
  readonly #home: string;
  #threads: { stamp: string; rows: DynamicRecord[] } | null = null;

  constructor(home: string) {
    this.#home = home;
  }

  readonly available = async (): Promise<boolean> => (await fileStamp(join(this.#home, STATE))) !== null;

  readonly list = async (openFiles: OpenFiles): Promise<SourceSession[]> => {
    if (!(await this.available())) return [];
    const [working, locks] = await Promise.all([this.#workingThreads(), realFolder(join(this.#home, LOCKS))]);
    const rows = await this.#threadRows();
    const origins = new Map(rows.map((row) => [row.id, codexOrigin(row.source)]));
    return rows.flatMap((row) => {
      const nativeId = textOf(row.id);
      const parent = parentThread(row.source);
      if (!nativeId || !parseExternalSessionId(externalSessionId("codex", nativeId))) return [];
      if (parent === undefined) return [];
      const open = openFiles.has(join(locks, `${nativeId}.lock`));
      const title = textOf(row.name) ?? textOf(row.title) ?? textOf(row.preview) ?? textOf(row.first_user_message);
      return [
        {
          id: externalSessionId("codex", nativeId),
          nativeId,
          app: "codex" as const,
          origin: parent === null ? codexOrigin(row.source) : (origins.get(parent) ?? ("desktop" as const)),
          title: title ? oneLine(title, TITLE_LENGTH) : null,
          folder: textOf(row.cwd),
          model: textOf(row.model),
          status: open && working.has(nativeId) ? ("working" as const) : ("idle" as const),
          open,
          archived: Number(row.archived) === 1,
          parentId: parent && externalSessionId("codex", parent),
          createdAt: timeOf(row.created_at_ms) ?? 0,
          updatedAt: timeOf(row.updated_at_ms) ?? 0,
          settings: { effort: textOf(row.reasoning_effort), home: null },
        },
      ];
    });
  };

  readonly stamp = async (): Promise<string | null> => (await databaseStamp(join(this.#home, HISTORY))).trim() || null;

  readonly read = async (session: SourceSession, limit: number): Promise<SourceTranscript> => {
    const working = session.status === "working";
    let result: SourceTranscript;
    let count = limit * ROWS_PER_MESSAGE;
    do {
      const rows = readRows(join(this.#home, HISTORY), ITEMS_SQL, session.nativeId, count);
      const builder = new TranscriptBuilder();
      for (const row of rows.reverse()) addCodexItem(builder, row);
      result = builder.finish(limit, rows.length < count, working);
      if (rows.length < count || result.messages.length >= limit) break;
      count *= ROWS_PER_MESSAGE;
    } while (count <= MAXIMUM_ROWS);
    return result;
  };

  async #threadRows(): Promise<DynamicRecord[]> {
    const path = join(this.#home, STATE);
    const stamp = await databaseStamp(path);
    if (this.#threads?.stamp !== stamp) this.#threads = { stamp, rows: readRows(path, THREADS_SQL) };
    return this.#threads.rows;
  }

  async #workingThreads(): Promise<Set<string>> {
    if (!(await fileStamp(join(this.#home, HISTORY)))) return new Set();
    const rows = readRows(join(this.#home, HISTORY), "SELECT thread_id FROM thread_turns WHERE status = 'inProgress'");
    return new Set(rows.flatMap((row) => textOf(row.thread_id) ?? []));
  }
}

function codexOrigin(source: unknown): "desktop" | "terminal" {
  return source === "vscode" ? "desktop" : "terminal";
}

function parentThread(source: unknown): string | null | undefined {
  const text = textOf(source);
  if (!text?.startsWith("{")) return null;
  const subagent = jsonRecord(text)?.subagent;
  const spawn = isDynamicRecord(subagent) ? subagent.thread_spawn : undefined;
  return (isDynamicRecord(spawn) && textOf(spawn.parent_thread_id)) || undefined;
}
