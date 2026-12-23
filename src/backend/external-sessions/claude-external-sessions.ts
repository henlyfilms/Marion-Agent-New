import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { externalSessionId, isClaudeHelperId, parseExternalSessionId } from "@marion/contracts/ipc";
import { type DynamicRecord, isString } from "@marion/contracts/runtime-values";
import { ClaudeTranscript, OWN_ENTRYPOINTS } from "./claude-transcript";
import {
  type ExternalSessionSource,
  NO_TRANSCRIPT,
  type SourceSession,
  type SourceTranscript,
  timeOf,
} from "./external-session-source";
import {
  type FileStamp,
  fileStamp,
  jsonRecord,
  mapLimited,
  oneLine,
  readHead,
  readTailLines,
  stampText,
  textOf,
} from "./session-files";

const HEAD_BYTES = [32 * 1024, 256 * 1024] as const;
const FILES_AT_ONCE = 48;
const TRANSCRIPT = ".jsonl";
const HELPERS = "subagents";
const HELPER_ACTIVE_MS = 60_000;
const TAIL_BYTES = [2 * 1024 * 1024, 24 * 1024 * 1024] as const;
const TITLE_LENGTH = 160;

export interface ClaudeLiveSession {
  status: "busy" | "waiting" | "idle";
  folder: string | null;
}

export interface ClaudeExternalSessionsOptions {
  configDirectory: string;
  desktopDirectory: string;
  liveSessions: () => Promise<ReadonlyMap<string, ClaudeLiveSession>>;
}

interface Transcript extends FileStamp {
  path: string;
}

interface TranscriptHead {
  own: boolean;
  empty: boolean;
  title: string | null;
  folder: string | null;
  createdAt: number | null;
}

interface KeptHead extends FileStamp {
  head: TranscriptHead;
}

interface KeptMeta extends FileStamp {
  title: string | null;
  model: string | null;
}

export class ClaudeExternalSessions implements ExternalSessionSource {
  readonly #options: ClaudeExternalSessionsOptions;
  readonly #desktop = new Map<string, { mtimeMs: number; record: DynamicRecord | null }>();
  readonly #heads = new Map<string, KeptHead>();
  readonly #metas = new Map<string, KeptMeta>();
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
    const newestFirst = records.sort(
      (left, right) => (timeOf(right.lastActivityAt) ?? 0) - (timeOf(left.lastActivityAt) ?? 0),
    );
    for (const record of newestFirst) {
      const nativeId = textOf(record.cliSessionId);
      if (!nativeId || known.has(nativeId)) continue;
      known.add(nativeId);
      const transcript = transcripts.get(nativeId);
      if (!transcript) continue;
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
        archived: record.isArchived === true,
        parentId: null,
        createdAt: timeOf(record.createdAt) ?? 0,
        updatedAt: Math.max(timeOf(record.lastActivityAt) ?? 0, Math.round(transcript.mtimeMs)),
        settings: { effort: textOf(record.effort), home: null },
      });
    }
    const others = [...transcripts].filter(([id]) => !known.has(id));
    const heads = await mapLimited(others, FILES_AT_ONCE, ([, transcript]) => this.#head(transcript, false));
    others.forEach(([nativeId, transcript], index) => {
      const head = heads[index];
      if (!head || head.own || head.empty) return;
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
        archived: false,
        parentId: null,
        createdAt: head.createdAt ?? Math.round(transcript.mtimeMs),
        updatedAt: Math.round(transcript.mtimeMs),
        settings: { effort: null, home: null },
      });
    });
    return [...sessions, ...(await this.#helpers(sessions, transcripts))];
  };

  readonly stamp = async (session: SourceSession): Promise<string | null> => {
    const path = await this.#path(session);
    const stamp = path === null ? null : await fileStamp(path);
    return stamp && stampText(stamp);
  };

  readonly read = async (session: SourceSession, limit: number): Promise<SourceTranscript> => {
    const path = await this.#path(session);
    let result = NO_TRANSCRIPT;
    if (path === null) return result;
    for (const bytes of TAIL_BYTES) {
      const { lines, whole } = await readTailLines(path, bytes);
      const transcript = new ClaudeTranscript({ helper: session.parentId !== null });
      for (const line of lines) transcript.add(line);
      const finished = transcript.builder.finish(limit, whole, session.status !== "idle");
      result = { ...finished, model: transcript.model };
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
            .filter((name) => name.endsWith(TRANSCRIPT))
            .map(async (name) => {
              const path = join(root, folder, name);
              const stamp = await fileStamp(path);
              const id = name.slice(0, -TRANSCRIPT.length);
              if (isClaudeHelperId(id) || !parseExternalSessionId(externalSessionId("claude", id))) return;
              const current = transcripts.get(id);
              if (!stamp || (current && current.mtimeMs >= stamp.mtimeMs)) return;
              transcripts.set(id, { path, ...stamp });
              this.#paths.set(id, path);
            }),
        );
      }),
    );
    return transcripts;
  }

  async #helpers(
    parents: readonly SourceSession[],
    transcripts: ReadonlyMap<string, Transcript>,
  ): Promise<SourceSession[]> {
    const found = await mapLimited(parents, FILES_AT_ONCE, async (parent) => {
      const transcript = transcripts.get(parent.nativeId);
      if (!transcript) return [];
      const folder = join(transcript.path.slice(0, -TRANSCRIPT.length), HELPERS);
      const names = await readdir(folder).catch(() => []);
      const files = names.filter(
        (name) => name.endsWith(TRANSCRIPT) && isClaudeHelperId(name.slice(0, -TRANSCRIPT.length)),
      );
      return files.map((name) => ({ parent, path: join(folder, name), nativeId: name.slice(0, -TRANSCRIPT.length) }));
    });
    const helpers = await mapLimited(found.flat(), FILES_AT_ONCE, async ({ parent, path, nativeId }) => {
      const stamp = await fileStamp(path);
      if (!stamp) return null;
      const [head, meta] = await Promise.all([this.#head({ path, ...stamp }, true), this.#helperMeta(path)]);
      const updatedAt = Math.round(stamp.mtimeMs);
      const working = parent.status === "working" && Date.now() - updatedAt < HELPER_ACTIVE_MS;
      const session: SourceSession = {
        id: externalSessionId("claude", nativeId),
        nativeId,
        app: "claude",
        origin: parent.origin,
        title: meta?.title ?? head.title,
        folder: head.folder ?? parent.folder,
        model: meta?.model ?? null,
        status: working ? "working" : "idle",
        open: working,
        archived: parent.archived,
        parentId: parent.id,
        createdAt: head.createdAt ?? updatedAt,
        updatedAt,
        settings: { effort: null, home: null },
      };
      return { path, session };
    });
    const newest = new Map<string, SourceSession>();
    for (const helper of helpers) {
      if (!helper) continue;
      const { path, session } = helper;
      if ((newest.get(session.nativeId)?.updatedAt ?? -1) >= session.updatedAt) continue;
      newest.set(session.nativeId, session);
      this.#paths.set(session.nativeId, path);
    }
    return [...newest.values()];
  }

  async #helperMeta(transcript: string): Promise<KeptMeta | null> {
    const path = `${transcript.slice(0, -TRANSCRIPT.length)}.meta.json`;
    const stamp = await fileStamp(path);
    if (!stamp) return null;
    const cached = this.#metas.get(path);
    if (cached && sameFile(cached, stamp)) return cached;
    const record = jsonRecord(await readHead(path, stamp.size).catch(() => ""));
    const title = textOf(record?.description);
    const meta = { ...stamp, title: title && oneLine(title, TITLE_LENGTH), model: textOf(record?.model) };
    if (record) this.#metas.set(path, meta);
    return meta;
  }

  async #head({ path, mtimeMs, size }: Transcript, helper: boolean): Promise<TranscriptHead> {
    const cached = this.#heads.get(path);
    if (cached && (sameFile(cached, { mtimeMs, size }) || (isSettled(cached.head) && size >= cached.size)))
      return cached.head;
    let head: TranscriptHead = { own: false, empty: true, title: null, folder: null, createdAt: null };
    for (const bytes of HEAD_BYTES) {
      const text = await readHead(path, bytes).catch(() => null);
      if (text === null) return head;
      head = transcriptHead(text.split("\n"), size <= bytes, helper);
      if (isSettled(head) || size <= bytes) break;
    }
    if (!head.own && !head.empty && head.folder === null) {
      const tail = await readTailLines(path, HEAD_BYTES[1]).catch(() => null);
      if (tail) {
        const { own, folder } = transcriptHead(tail.lines, false, helper);
        head = { ...head, own, folder };
      }
    }
    this.#heads.set(path, { mtimeMs, size, head });
    return head;
  }
}

function sameFile(left: FileStamp, right: FileStamp): boolean {
  return left.mtimeMs === right.mtimeMs && left.size === right.size;
}

function isSettled(head: TranscriptHead): boolean {
  return head.own || head.title !== null;
}

function transcriptHead(lines: readonly string[], whole: boolean, helper: boolean): TranscriptHead {
  const transcript = new ClaudeTranscript({ helper });
  let entry: DynamicRecord | null = null;
  let first: string | null = null;
  for (const line of lines) {
    const record = jsonRecord(line);
    if (!record) continue;
    if (!entry && isString(record.entrypoint)) entry = record;
    if (first === null) {
      transcript.add(record);
      first = transcript.builder.firstUserText();
    }
    if (entry && first !== null) break;
  }
  return {
    own: isString(entry?.entrypoint) && OWN_ENTRYPOINTS.test(entry.entrypoint),
    empty: first === null && whole,
    title: first === null ? null : oneLine(first, TITLE_LENGTH) || null,
    folder: textOf(entry?.cwd),
    createdAt: timeOf(entry?.timestamp),
  };
}

function desktopFields(record: DynamicRecord): DynamicRecord {
  const { cliSessionId, isArchived, title, cwd, model, effort, createdAt, lastActivityAt } = record;
  return { cliSessionId, isArchived, title, cwd, model, effort, createdAt, lastActivityAt };
}

function claudeStatus(live: ClaudeLiveSession | undefined): SourceSession["status"] {
  if (live?.status === "busy") return "working";
  return live?.status === "waiting" ? "waiting" : "idle";
}
