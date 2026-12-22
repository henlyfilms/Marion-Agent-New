import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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
import { fileStamp, jsonRecord, oneLine, readRows, readTailLines, realFolder, textOf } from "./session-files";

const HOMES = [
  { name: "antigravity", origin: "desktop" },
  { name: "antigravity-ide", origin: "desktop" },
  { name: "antigravity-cli", origin: "terminal" },
] as const;
const SUMMARIES = "conversation_summaries.db";
const TITLE_LENGTH = 160;
const LIST_LIMIT = 200;
const TAIL_BYTES = [2 * 1024 * 1024, 24 * 1024 * 1024] as const;

const SUMMARIES_SQL = `
  SELECT conversation_id, title, preview, workspace_uris, status, not_fully_idle, last_modified_time, last_user_input_time
  FROM conversation_summaries
  WHERE parent_conversation_id = '' AND killed = 0
  ORDER BY last_modified_time DESC
  LIMIT ?`;

export class AntigravityExternalSessions implements ExternalSessionSource {
  readonly #geminiHome: string;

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
      for (const row of readRows(join(home, SUMMARIES), SUMMARIES_SQL, LIST_LIMIT)) {
        const nativeId = textOf(row.conversation_id);
        if (!nativeId || !stored.has(`${nativeId}.db`)) continue;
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
          createdAt: timeOf(row.last_user_input_time) ?? updatedAt,
          updatedAt,
          settings: { effort: null, permissionMode: null, home: name },
        });
      }
    }
    return [...sessions.values()];
  };

  readonly read = async (session: SourceSession, limit: number): Promise<SourceTranscript> => {
    const home = session.settings.home;
    if (!home) return { messages: [], earlier: false };
    const path = join(
      this.#geminiHome,
      home,
      "brain",
      session.nativeId,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    if (!(await fileStamp(path))) return { messages: [], earlier: false };
    let result: SourceTranscript = { messages: [], earlier: false };
    for (const bytes of TAIL_BYTES) {
      const { lines, whole } = await readTailLines(path, bytes);
      result = lastMessages(antigravityMessages(lines), limit, whole);
      if (whole || result.messages.length >= limit) break;
    }
    return result;
  };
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

function antigravityMessages(lines: readonly string[]): ExternalSessionMessage[] {
  const messages = new Map<string, ExternalSessionMessage>();
  for (const line of lines) {
    const record = jsonRecord(line);
    if (!record) continue;
    const id = String(record.step_index);
    const at = timeOf(record.created_at);
    if (record.type === "USER_INPUT" && isString(record.content)) {
      const text = /<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/u.exec(record.content)?.[1] ?? record.content;
      if (text.trim()) messages.set(id, message(id, "user", text.trim(), at));
    }
    if (record.type !== "PLANNER_RESPONSE") continue;
    const text = textOf(record.content);
    if (text) messages.set(id, message(id, "assistant", text.trim(), at));
    const calls = Array.isArray(record.tool_calls) ? record.tool_calls.filter(isDynamicRecord) : [];
    calls.forEach((call, index) => {
      const key = `${id}:${index}`;
      messages.set(key, message(key, "tool", toolLine(textOf(call.name) ?? "Tool", toolDetail(call.args)), at));
    });
  }
  return [...messages.values()];
}

function toolDetail(args: unknown): string | null {
  if (!isDynamicRecord(args)) return null;
  const known: DynamicRecord = args;
  return ["toolSummary", "CommandLine", "TargetFile", "AbsolutePath", "Query", "Url"]
    .map((name) => textOf(known[name]))
    .reduce((found, value) => found ?? value?.replace(/^"|"$/gu, "") ?? null, null);
}
