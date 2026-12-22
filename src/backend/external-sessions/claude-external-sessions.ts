import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { type ExternalSessionMessage, externalSessionId } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import {
  isClaudeCompactionSummary,
  isClaudeInterruptMarker,
  isClaudeLocalCommand,
  isClaudeTaskNotification,
} from "../conversation-snapshots";
import {
  type ExternalSessionSource,
  lastMessages,
  message,
  type SourceSession,
  type SourceTranscript,
  timeOf,
  toolLine,
} from "./external-session-source";
import { fileStamp, jsonRecord, oneLine, readHead, readTailLines, textOf } from "./session-files";

const TERMINAL_LIMIT = 60;
const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = [2 * 1024 * 1024, 24 * 1024 * 1024] as const;
const TITLE_LENGTH = 160;
const OWN_ENTRYPOINTS = /^marion/u;

export interface ClaudeLiveSession {
  status: "busy" | "waiting" | "idle";
  folder: string | null;
}

export interface ClaudeExternalSessionsOptions {
  configDirectory: string;
  desktopDirectory: string;
  liveSessions: () => Promise<ReadonlyMap<string, ClaudeLiveSession>>;
}

interface Transcript {
  path: string;
  mtimeMs: number;
}

interface TranscriptHead {
  own: boolean;
  title: string | null;
  folder: string | null;
  createdAt: number | null;
}

export class ClaudeExternalSessions implements ExternalSessionSource {
  readonly #options: ClaudeExternalSessionsOptions;
  readonly #desktop = new Map<string, { mtimeMs: number; record: DynamicRecord | null }>();
  readonly #heads = new Map<string, TranscriptHead>();
  readonly #paths = new Map<string, string>();

  constructor(options: ClaudeExternalSessionsOptions) {
    this.#options = options;
  }

  readonly available = async (): Promise<boolean> =>
    (await fileStamp(this.#options.desktopDirectory)) !== null ||
    (await fileStamp(join(this.#options.configDirectory, "projects"))) !== null;

  readonly list = async (): Promise<SourceSession[]> => {
    const [records, transcripts, live] = await Promise.all([
      this.#desktopRecords(),
      this.#transcripts(),
      this.#options.liveSessions(),
    ]);
    const known = new Set<string>();
    const sessions: SourceSession[] = [];
    for (const record of records) {
      const nativeId = textOf(record.cliSessionId);
      if (!nativeId) continue;
      known.add(nativeId);
      const transcript = transcripts.get(nativeId);
      if (record.isArchived === true || !transcript) continue;
      const active = live.get(nativeId);
      sessions.push({
        id: externalSessionId("claude", nativeId),
        nativeId,
        app: "claude",
        origin: "desktop",
        title: isString(record.title) ? oneLine(record.title, TITLE_LENGTH) || null : null,
        folder: textOf(record.cwd),
        model: textOf(record.model),
        status: claudeStatus(active),
        open: active !== undefined,
        createdAt: timeOf(record.createdAt) ?? 0,
        updatedAt: Math.max(timeOf(record.lastActivityAt) ?? 0, Math.round(transcript.mtimeMs)),
        settings: { effort: textOf(record.effort), permissionMode: textOf(record.permissionMode), home: null },
      });
    }
    const others = [...transcripts].filter(([id]) => !known.has(id)).sort((a, b) => b[1].mtimeMs - a[1].mtimeMs);
    const desktopCount = sessions.length;
    for (const [nativeId, transcript] of others.slice(0, TERMINAL_LIMIT * 4)) {
      if (sessions.length >= desktopCount + TERMINAL_LIMIT) break;
      const head = await this.#head(transcript.path);
      if (head.own || !head.title) continue;
      const active = live.get(nativeId);
      sessions.push({
        id: externalSessionId("claude", nativeId),
        nativeId,
        app: "claude",
        origin: "terminal",
        title: head.title,
        folder: active?.folder ?? head.folder,
        model: null,
        status: claudeStatus(active),
        open: active !== undefined,
        createdAt: head.createdAt ?? Math.round(transcript.mtimeMs),
        updatedAt: Math.round(transcript.mtimeMs),
        settings: { effort: null, permissionMode: null, home: null },
      });
    }
    return sessions;
  };

  readonly read = async (session: SourceSession, limit: number): Promise<SourceTranscript> => {
    const path = this.#paths.get(session.nativeId) ?? (await this.#transcripts()).get(session.nativeId)?.path;
    if (!path) return { messages: [], earlier: false };
    let result: SourceTranscript = { messages: [], earlier: false };
    for (const bytes of TAIL_BYTES) {
      const { lines, whole } = await readTailLines(path, bytes);
      result = lastMessages(claudeMessages(lines), limit, whole);
      if (whole || result.messages.length >= limit) break;
    }
    return result;
  };

  async #desktopRecords(): Promise<DynamicRecord[]> {
    const { desktopDirectory } = this.#options;
    const names = await readdir(desktopDirectory, { recursive: true }).catch(() => []);
    const paths = names.filter((name) => /(?:^|\/)local_[^/]+\.json$/u.test(name));
    const seen = new Set(paths);
    for (const path of this.#desktop.keys()) if (!seen.has(path)) this.#desktop.delete(path);
    const records = await Promise.all(
      paths.map(async (name) => {
        const path = join(desktopDirectory, name);
        const stamp = await fileStamp(path);
        if (!stamp) return null;
        const cached = this.#desktop.get(name);
        if (cached?.mtimeMs === stamp.mtimeMs) return cached.record;
        const record = jsonRecord(await readHead(path, stamp.size).catch(() => "")) ?? cached?.record ?? null;
        const kept = record && desktopFields(record);
        this.#desktop.set(name, { mtimeMs: stamp.mtimeMs, record: kept });
        return kept;
      }),
    );
    return records.filter((record) => record !== null);
  }

  async #transcripts(): Promise<Map<string, Transcript>> {
    const root = join(this.#options.configDirectory, "projects");
    const folders = await readdir(root).catch(() => []);
    const transcripts = new Map<string, Transcript>();
    await Promise.all(
      folders.map(async (folder) => {
        const names = await readdir(join(root, folder)).catch(() => []);
        await Promise.all(
          names
            .filter((name) => name.endsWith(".jsonl"))
            .map(async (name) => {
              const path = join(root, folder, name);
              const stamp = await fileStamp(path);
              const id = name.slice(0, -".jsonl".length);
              const current = transcripts.get(id);
              if (!stamp || (current && current.mtimeMs >= stamp.mtimeMs)) return;
              transcripts.set(id, { path, mtimeMs: stamp.mtimeMs });
              this.#paths.set(id, path);
            }),
        );
      }),
    );
    return transcripts;
  }

  async #head(path: string): Promise<TranscriptHead> {
    const cached = this.#heads.get(path);
    if (cached) return cached;
    const records = (await readHead(path, HEAD_BYTES).catch(() => "")).split("\n").map(jsonRecord);
    const entry = records.find((record) => isString(record?.entrypoint));
    const first = claudeMessages(records).find(({ role }) => role === "user");
    const head = {
      own: isString(entry?.entrypoint) && OWN_ENTRYPOINTS.test(entry.entrypoint),
      title: first ? oneLine(first.text, TITLE_LENGTH) : null,
      folder: textOf(entry?.cwd),
      createdAt: timeOf(entry?.timestamp),
    };
    if (head.own || head.title) this.#heads.set(path, head);
    return head;
  }
}

function desktopFields(record: DynamicRecord): DynamicRecord {
  const { cliSessionId, isArchived, title, cwd, model, effort, permissionMode, createdAt, lastActivityAt } = record;
  return { cliSessionId, isArchived, title, cwd, model, effort, permissionMode, createdAt, lastActivityAt };
}

function claudeStatus(live: ClaudeLiveSession | undefined): SourceSession["status"] {
  if (live?.status === "busy") return "working";
  return live?.status === "waiting" ? "waiting" : "idle";
}

function claudeMessages(lines: readonly (string | DynamicRecord | null)[]): ExternalSessionMessage[] {
  const messages = new Map<string, ExternalSessionMessage>();
  for (const line of lines) {
    const record = typeof line === "string" ? jsonRecord(line) : line;
    if (!record || (record.type !== "user" && record.type !== "assistant")) continue;
    if (record.isSidechain === true || record.isMeta === true || record.isCompactSummary === true) continue;
    if (!isString(record.uuid) || !isDynamicRecord(record.message)) continue;
    const { content } = record.message;
    const at = timeOf(record.timestamp);
    const blocks = isString(content) ? [{ type: "text", text: content }] : Array.isArray(content) ? content : [];
    blocks.filter(isDynamicRecord).forEach((block, index) => {
      const id = `${record.uuid}:${index}`;
      if (block.type === "tool_use" && isString(block.name))
        messages.set(id, message(id, "tool", toolLine(toolName(block.name), toolDetail(block.input)), at));
      if (block.type !== "text" || !isString(block.text)) return;
      const role = record.type === "user" ? "user" : "assistant";
      const text = role === "user" ? personText(block.text) : block.text.trim();
      if (text) messages.set(id, message(id, role, text, at));
    });
  }
  return [...messages.values()];
}

function personText(value: string): string | null {
  const text = value.replace(/<system-reminder[^>]*>[\s\S]*?<\/system-reminder[^>]*>/gu, "").trim();
  if (isClaudeCompactionSummary(text) || isClaudeLocalCommand(text) || isClaudeTaskNotification(text)) return null;
  return text.length === 0 || isClaudeInterruptMarker(text) ? null : text;
}

function toolName(name: string): string {
  return name.replace(/^mcp__/u, "").replace(/__/gu, " ");
}

function toolDetail(input: unknown): string | null {
  if (!isDynamicRecord(input)) return null;
  return [input.description, input.file_path, input.path, input.command, input.pattern, input.query, input.url]
    .map(textOf)
    .reduce((found, value) => found ?? value, null);
}
