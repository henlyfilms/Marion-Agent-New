import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { externalSessionId } from "@marion/contracts/ipc";
import { type DynamicRecord, isString } from "@marion/contracts/runtime-values";
import { ClaudeTranscript } from "./claude-transcript";
import {
  type ExternalSessionSource,
  NO_TRANSCRIPT,
  type SourceSession,
  type SourceTranscript,
  timeOf,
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
        settings: { effort: textOf(record.effort), home: null },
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
        settings: { effort: null, home: null },
      });
    }
    return sessions;
  };

  readonly stamp = async (session: SourceSession): Promise<string | null> => {
    const path = await this.#path(session);
    const stamp = path === null ? null : await fileStamp(path);
    return stamp && `${stamp.mtimeMs}:${stamp.size}`;
  };

  readonly read = async (session: SourceSession, limit: number): Promise<SourceTranscript> => {
    const path = await this.#path(session);
    let result = NO_TRANSCRIPT;
    if (path === null) return result;
    for (const bytes of TAIL_BYTES) {
      const { lines, whole } = await readTailLines(path, bytes);
      const transcript = new ClaudeTranscript();
      for (const line of lines) transcript.add(line);
      result = transcript.builder.finish(limit, whole, session.status !== "idle");
      if (whole || result.messages.length >= limit) break;
    }
    return result;
  };

  async #path({ nativeId }: SourceSession): Promise<string | null> {
    return this.#paths.get(nativeId) ?? (await this.#transcripts()).get(nativeId)?.path ?? null;
  }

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
    const transcript = new ClaudeTranscript();
    for (const record of records) transcript.add(record);
    const first = transcript.builder.finish(records.length, true, false).messages.find(({ type }) => type === "user");
    const head = {
      own: isString(entry?.entrypoint) && OWN_ENTRYPOINTS.test(entry.entrypoint),
      title: first?.type === "user" ? oneLine(first.text, TITLE_LENGTH) || null : null,
      folder: textOf(entry?.cwd),
      createdAt: timeOf(entry?.timestamp),
    };
    if (head.own || head.title) this.#heads.set(path, head);
    return head;
  }
}

function desktopFields(record: DynamicRecord): DynamicRecord {
  const { cliSessionId, isArchived, title, cwd, model, effort, createdAt, lastActivityAt } = record;
  return { cliSessionId, isArchived, title, cwd, model, effort, createdAt, lastActivityAt };
}

function claudeStatus(live: ClaudeLiveSession | undefined): SourceSession["status"] {
  if (live?.status === "busy") return "working";
  return live?.status === "waiting" ? "waiting" : "idle";
}
