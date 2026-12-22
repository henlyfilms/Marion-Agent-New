import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { externalSessionId, parseExternalSessionId } from "@marion/contracts/ipc";
import { type DynamicRecord, isString } from "@marion/contracts/runtime-values";
import { AntigravityTranscript } from "./antigravity-transcript";
import {
  type ExternalSessionSource,
  NO_TRANSCRIPT,
  type SourceSession,
  type SourceTranscript,
  timeOf,
} from "./external-session-source";
import type { OpenFiles } from "./open-session-files";
import {
  databaseStamp,
  fileStamp,
  mapLimited,
  oneLine,
  readHead,
  readRows,
  readTailLines,
  realFolder,
  stampText,
  textOf,
} from "./session-files";

const HOMES = [
  { name: "antigravity", origin: "desktop" },
  { name: "antigravity-ide", origin: "desktop" },
  { name: "antigravity-cli", origin: "terminal" },
] as const;
const SUMMARIES = "conversation_summaries.db";
const NOTES = ".pbtxt";
const TITLE_LENGTH = 160;
const FILES_AT_ONCE = 48;
const QUOTED = /"(?:[^"\\]|\\.)*"/gu;
const ARCHIVED = /(?:^|\s)archived:\s*true\b/u;
const TAIL_BYTES = [2 * 1024 * 1024, 24 * 1024 * 1024] as const;

const SUMMARIES_SQL = `
  SELECT conversation_id, title, preview, workspace_uris, status, not_fully_idle, last_modified_time, last_user_input_time,
         parent_conversation_id
  FROM conversation_summaries
  WHERE killed = 0`;

export class AntigravityExternalSessions implements ExternalSessionSource {
  readonly #geminiHome: string;
  readonly #rows = new Map<string, { stamp: string; rows: DynamicRecord[] }>();
  readonly #archived = new Map<string, { stamp: string; archived: boolean }>();

  constructor(geminiHome: string) {
    this.#geminiHome = geminiHome;
  }

  readonly available = async (): Promise<boolean> => {
    const stamps = await Promise.all(HOMES.map(({ name }) => fileStamp(join(this.#geminiHome, name, SUMMARIES))));
    return stamps.some((stamp) => stamp !== null);
  };

  readonly list = async (openFiles: OpenFiles): Promise<SourceSession[]> => {
    const sessions = new Map<string, SourceSession>();
    for (const { name, origin } of HOMES) {
      const home = join(this.#geminiHome, name);
      const conversations = await realFolder(join(home, "conversations"));
      const stored = new Set(await readdir(conversations).catch(() => []));
      if (stored.size === 0 || !(await fileStamp(join(home, SUMMARIES)))) continue;
      const archived = await this.#archivedConversations(join(home, "annotations"));
      for (const row of await this.#summaries(join(home, SUMMARIES))) {
        const nativeId = textOf(row.conversation_id);
        if (!nativeId || !stored.has(`${nativeId}.db`)) continue;
        if (!parseExternalSessionId(externalSessionId("antigravity", nativeId))) continue;
        const parent = textOf(row.parent_conversation_id);
        const programs = openFiles.get(join(conversations, `${nativeId}.db`));
        const open = programs !== undefined && (origin === "desktop" || [...programs].some(isTerminalProgram));
        const updatedAt = timeOf(row.last_modified_time) ?? 0;
        const other = sessions.get(nativeId);
        if (other && !open && (other.open || other.updatedAt >= updatedAt)) continue;
        const title = textOf(row.title) ?? textOf(row.preview);
        const running = row.status === "CASCADE_RUN_STATUS_RUNNING" || Number(row.not_fully_idle) === 1;
        sessions.set(nativeId, {
          id: externalSessionId("antigravity", nativeId),
          nativeId,
          app: "antigravity",
          origin,
          title: title ? oneLine(title, TITLE_LENGTH) : null,
          folder: workspaceFolder(row.workspace_uris),
          model: null,
          status: open && running ? "working" : "idle",
          open,
          archived: archived.has(nativeId),
          parentId: parent && externalSessionId("antigravity", parent),
          createdAt: timeOf(row.last_user_input_time) ?? updatedAt,
          updatedAt,
          settings: { effort: null, home: name },
        });
      }
    }
    return [...sessions.values()];
  };

  readonly stamp = async (session: SourceSession): Promise<string | null> => {
    const path = this.#path(session);
    const stamp = path === null ? null : await fileStamp(path);
    return stamp && stampText(stamp);
  };

  readonly read = async (session: SourceSession, limit: number): Promise<SourceTranscript> => {
    const path = this.#path(session);
    let result = NO_TRANSCRIPT;
    if (path === null || !(await fileStamp(path))) return result;
    for (const bytes of TAIL_BYTES) {
      const { lines, whole } = await readTailLines(path, bytes);
      const transcript = new AntigravityTranscript();
      for (const line of lines) transcript.add(line);
      result = transcript.builder.finish(limit, whole, session.status === "working");
      if (whole || result.messages.length >= limit) break;
    }
    return result;
  };

  async #summaries(path: string): Promise<DynamicRecord[]> {
    const stamp = await databaseStamp(path);
    const cached = this.#rows.get(path);
    if (cached?.stamp === stamp) return cached.rows;
    const rows = readRows(path, SUMMARIES_SQL);
    this.#rows.set(path, { stamp, rows });
    return rows;
  }

  async #archivedConversations(folder: string): Promise<ReadonlySet<string>> {
    const names = (await readdir(folder).catch(() => [])).filter((name) => name.endsWith(NOTES));
    const marks = await mapLimited(names, FILES_AT_ONCE, async (name) => {
      const path = join(folder, name);
      const file = await fileStamp(path);
      if (!file) return [];
      const stamp = stampText(file);
      let mark = this.#archived.get(path);
      if (mark?.stamp !== stamp) {
        const notes = await readHead(path, file.size).catch(() => "");
        mark = { stamp, archived: ARCHIVED.test(notes.replace(QUOTED, "")) };
        this.#archived.set(path, mark);
      }
      return mark.archived ? [name.slice(0, -NOTES.length)] : [];
    });
    return new Set(marks.flat());
  }

  #path({ nativeId, settings }: SourceSession): string | null {
    if (!settings.home) return null;
    const logs = join("brain", nativeId, ".system_generated", "logs", "transcript.jsonl");
    return join(this.#geminiHome, settings.home, logs);
  }
}

function isTerminalProgram(program: string): boolean {
  return program.startsWith("agy");
}

function workspaceFolder(value: unknown): string | null {
  if (!isString(value)) return null;
  try {
    const uris: unknown[] = JSON.parse(value);
    const uri = Array.isArray(uris) ? uris.find((entry) => isString(entry) && entry.startsWith("file://")) : null;
    return isString(uri) ? fileURLToPath(uri) : null;
  } catch {
    return null;
  }
}
