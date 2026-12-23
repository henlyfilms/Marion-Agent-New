import { createHash } from "node:crypto";
import {
  EXTERNAL_MESSAGE_LIMIT,
  EXTERNAL_SESSION_APPS,
  type ExternalSession,
  type ExternalSessionApp,
  type ExternalSessionContinueResult,
  type ExternalSessionList,
  type ExternalSessionListContent,
  type ExternalSessionListInput,
  type ExternalSessionReadInput,
  type ExternalSessionTranscript,
} from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n";
import { createMarionLogger, redactText } from "@marion/logging";
import { AntigravityExternalSessions } from "./antigravity-external-sessions";
import { ClaudeExternalSessions, type ClaudeLiveSession } from "./claude-external-sessions";
import { CodexExternalSessions } from "./codex-external-sessions";
import {
  type ExternalSessionSource,
  type SourceSession,
  type SourceTranscript,
  withListedParents,
} from "./external-session-source";
import { type OpenFiles, openSessionFiles } from "./open-session-files";
import { oneLine } from "./session-files";
import { runCli, type SessionCli } from "./session-processes";

const logger = createMarionLogger("external-sessions");
const LIST_AGE_MS = 1_500;
const LIVE_TIMEOUT_MS = 5_000;
const ERROR_LENGTH = 300;
const KEPT_TRANSCRIPTS = 16;

export interface ExternalSessionContinuations {
  readonly copies: () => ReadonlySet<string>;
  readonly of: (sessionId: string) => ExternalSessionContinueResult | null;
}

export interface ExternalSessionOverride {
  title?: string;
  archived?: boolean;
  hidden?: boolean;
}

export interface ExternalSessionsOptions {
  claudeConfigDirectory: string;
  claudeDesktopDirectory: string;
  codexHome: string;
  geminiHome: string;
  resolveCli: (app: ExternalSessionApp) => Promise<SessionCli>;
  openFiles?: () => Promise<OpenFiles | null>;
  openLink: (url: string) => Promise<void>;
  continuations?: ExternalSessionContinuations;
  overrideOf?: (sessionId: string) => ExternalSessionOverride | undefined;
}

export interface ExternalSessionSnapshot {
  session: SourceSession;
  transcript: SourceTranscript;
  version: string;
}

interface Snapshot {
  sessions: SourceSession[];
  apps: ExternalSessionApp[];
}

interface KeptList {
  text: string;
  version: string;
}

interface KeptTranscript {
  stamp: string;
  version: string;
  transcript: SourceTranscript;
}

function failureText(error: unknown): string {
  return oneLine(redactText(error instanceof Error ? error.message : String(error)), ERROR_LENGTH);
}

function contentVersion(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 40);
}

export class ExternalSessions {
  readonly #options: ExternalSessionsOptions;
  readonly #sources: Readonly<Record<ExternalSessionApp, ExternalSessionSource>>;
  readonly #lastRead = new Map<ExternalSessionApp, SourceSession[]>();
  readonly #transcripts = new Map<string, KeptTranscript>();
  #snapshot: Promise<Snapshot> | null = null;
  #snapshotAt = 0;
  #lastSnapshot: Snapshot | null = null;
  #lastList: KeptList | null = null;

  constructor(options: ExternalSessionsOptions) {
    this.#options = options;
    this.#sources = {
      claude: new ClaudeExternalSessions({
        configDirectory: options.claudeConfigDirectory,
        desktopDirectory: options.claudeDesktopDirectory,
        liveSessions: () => this.#liveClaudeSessions(),
      }),
      codex: new CodexExternalSessions(options.codexHome),
      antigravity: new AntigravityExternalSessions(options.geminiHome),
    };
  }

  async list({ version }: ExternalSessionListInput = { version: null }): Promise<ExternalSessionList> {
    const { sessions, apps } = await this.#current();
    const copies = this.#options.continuations?.copies();
    const kept = sessions.filter(({ id, nativeId }) => !copies?.has(nativeId) && !this.#override(id)?.hidden);
    const content: ExternalSessionListContent = {
      sessions: withListedParents(kept).map((session) => this.#shown(session)),
      apps,
    };
    const text = JSON.stringify(content);
    if (this.#lastList?.text !== text) this.#lastList = { text, version: contentVersion(text) };
    const list = this.#lastList;
    return { version: list.version, content: list.version === version ? null : content };
  }

  async read({ id, limit, version }: ExternalSessionReadInput): Promise<ExternalSessionTranscript> {
    const session = await this.#session(id);
    const kept = await this.#transcript(session, limit);
    return {
      session: this.#shown(session),
      version: kept.version,
      workingSince: session.status === "idle" ? null : kept.transcript.turnStartedAt,
      content:
        kept.version === version ? null : { messages: kept.transcript.messages, earlier: kept.transcript.earlier },
    };
  }

  async snapshot(id: string, listAge = LIST_AGE_MS): Promise<ExternalSessionSnapshot> {
    const session = await this.#session(id, listAge);
    const { transcript, version } = await this.#transcript(session, EXTERNAL_MESSAGE_LIMIT);
    const shown = this.#withOverride(session);
    return { session: { ...shown, model: shown.model ?? transcript.model ?? null }, transcript, version };
  }

  async open(id: string): Promise<void> {
    const session = await this.#session(id);
    if (session.app === "claude" && session.parentId !== null) return this.open(session.parentId);
    if (session.app === "codex") return this.#options.openLink(`codex://threads/${session.nativeId}`);
    if (session.app === "antigravity") {
      const scheme = session.settings.home === "antigravity-ide" ? "antigravity-ide" : "antigravity";
      return this.#options.openLink(`${scheme}://`);
    }
    const cli = await this.#options.resolveCli("claude");
    await runCli({
      cli,
      argv: ["--desktop", "--resume", session.nativeId],
      folder: session.folder,
      signal: AbortSignal.timeout(20_000),
    });
  }

  async #session(id: string, listAge = LIST_AGE_MS): Promise<SourceSession> {
    const known = this.#lastSnapshot?.sessions.find((candidate) => candidate.id === id);
    if (known && Date.now() - this.#snapshotAt < listAge) return known;
    const refresh = this.#current();
    if (known) {
      refresh.catch(() => undefined);
      return known;
    }
    const session = (await refresh).sessions.find((candidate) => candidate.id === id);
    if (!session) throw new Error(sourceText("error.externalSession.missing"));
    return session;
  }

  async #transcript(session: SourceSession, limit: number): Promise<KeptTranscript> {
    const source = this.#sources[session.app];
    const key = `${session.id} ${limit}`;
    const stamp = `${(await source.stamp(session)) ?? "none"} ${session.status}`;
    const kept = this.#transcripts.get(key);
    this.#transcripts.delete(key);
    if (kept?.stamp === stamp) {
      this.#transcripts.set(key, kept);
      return kept;
    }
    const transcript = await source.read(session, limit);
    const fresh = { stamp, version: contentVersion(JSON.stringify(transcript)), transcript };
    this.#transcripts.set(key, fresh);
    for (const old of this.#transcripts.keys()) {
      if (this.#transcripts.size <= KEPT_TRANSCRIPTS) break;
      this.#transcripts.delete(old);
    }
    return fresh;
  }

  #shown(session: SourceSession): ExternalSession {
    const { nativeId: _nativeId, settings: _settings, ...shown } = this.#withOverride(session);
    return { ...shown, continued: this.#options.continuations?.of(session.id) ?? null };
  }

  #override(id: string): ExternalSessionOverride | undefined {
    return this.#options.overrideOf?.(id);
  }

  #withOverride(session: SourceSession): SourceSession {
    const override = this.#override(session.id);
    if (!override) return session;
    return {
      ...session,
      title: override.title ?? session.title,
      archived: override.archived ?? session.archived,
    };
  }

  #current(): Promise<Snapshot> {
    if (this.#snapshot && Date.now() - this.#snapshotAt < LIST_AGE_MS) return this.#snapshot;
    this.#snapshotAt = Date.now();
    const snapshot = this.#read().then((read) => {
      this.#lastSnapshot = read;
      return read;
    });
    this.#snapshot = snapshot;
    return snapshot;
  }

  async #read(): Promise<Snapshot> {
    const openFiles = await (this.#options.openFiles ?? openSessionFiles)().catch((error: unknown) => {
      logger.warn("Marion Agent could not read the open sessions.", { error: failureText(error) });
      return null;
    });
    const parts = await Promise.all(
      EXTERNAL_SESSION_APPS.map(async (app) => {
        const source = this.#sources[app];
        if (!(await source.available())) return null;
        try {
          const sessions = await source.list(openFiles ?? new Map());
          this.#lastRead.set(app, sessions);
          return { app, sessions };
        } catch (error) {
          logger.warn("Marion Agent could not read the sessions of another app.", {
            app,
            error: failureText(error),
          });
          return { app, sessions: this.#lastRead.get(app) ?? [] };
        }
      }),
    );
    const read = parts.filter((part) => part !== null);
    return {
      apps: read.map(({ app }) => app),
      sessions: read
        .flatMap(({ sessions }) => sessions)
        .sort((left, right) => right.updatedAt - left.updatedAt || (left.id < right.id ? -1 : 1)),
    };
  }

  async #liveClaudeSessions(): Promise<ReadonlyMap<string, ClaudeLiveSession>> {
    const live = new Map<string, ClaudeLiveSession>();
    const cli = await this.#options.resolveCli("claude").catch(() => null);
    if (!cli) return live;
    const output = await runCli({
      cli,
      argv: ["agents", "--json"],
      folder: null,
      signal: AbortSignal.timeout(LIVE_TIMEOUT_MS),
    });
    const entries = JSON.parse(output);
    if (!Array.isArray(entries)) throw new Error("Claude gave no list of open sessions.");
    for (const entry of entries.filter(isDynamicRecord)) {
      if (!isString(entry.sessionId)) continue;
      const status = entry.status === "busy" || entry.status === "waiting" ? entry.status : "idle";
      live.set(entry.sessionId, { status, folder: isString(entry.cwd) ? entry.cwd : null });
    }
    return live;
  }
}
