import { join } from "node:path";
import { externalSessionId } from "@marion/contracts/ipc";
import { addCodexItem } from "./codex-transcript";
import {
  type ExternalSessionSource,
  type SourceSession,
  type SourceTranscript,
  timeOf,
} from "./external-session-source";
import type { OpenFiles } from "./open-session-files";
import { fileStamp, oneLine, readRows, realFolder, textOf } from "./session-files";
import { TranscriptBuilder } from "./transcript-builder";

const STATE = "state_5.sqlite";
const HISTORY = "thread_history_1.sqlite";
const LOCKS = "thread-writer-locks";
const TITLE_LENGTH = 160;
const LIST_LIMIT = 200;
const ROWS_PER_MESSAGE = 6;
const MAXIMUM_ROWS = 20_000;

const THREADS_SQL = `
  SELECT id, cwd, title, name, preview, first_user_message, model, reasoning_effort, originator, source,
         created_at_ms, updated_at_ms
  FROM threads
  WHERE archived = 0 AND source NOT LIKE '{%' AND COALESCE(originator, '') NOT LIKE 'marion%'
  ORDER BY updated_at_ms DESC
  LIMIT ?`;

const ITEMS_SQL = `
  SELECT turn_id, item_id, item_type, item_json, created_at_ms
  FROM thread_items
  WHERE thread_id = ?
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
          settings: { effort: textOf(row.reasoning_effort), home: null },
        },
      ];
    });
  };

  readonly stamp = async (): Promise<string | null> => {
    const path = join(this.#home, HISTORY);
    const stamps = await Promise.all([fileStamp(path), fileStamp(`${path}-wal`)]);
    return stamps[0] && stamps.map((stamp) => (stamp ? `${stamp.mtimeMs}:${stamp.size}` : "")).join(":");
  };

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

  async #workingThreads(): Promise<Set<string>> {
    if (!(await fileStamp(join(this.#home, HISTORY)))) return new Set();
    const rows = readRows(join(this.#home, HISTORY), "SELECT thread_id FROM thread_turns WHERE status = 'inProgress'");
    return new Set(rows.flatMap((row) => textOf(row.thread_id) ?? []));
  }
}
