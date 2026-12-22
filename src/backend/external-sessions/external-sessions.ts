import { randomUUID } from "node:crypto";
import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import {
  EXTERNAL_SESSION_APPS,
  EXTERNAL_SESSION_LIMIT,
  type ExternalSession,
  type ExternalSessionApp,
  type ExternalSessionList,
  type ExternalSessionReadInput,
  type ExternalSessionReply,
  type ExternalSessionReplyInput,
  type ExternalSessionReplyResult,
  type ExternalSessionTranscript,
  externalSessionId,
} from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n";
import { createMarionLogger, redactText } from "@marion/logging";
import { AntigravityExternalSessions } from "./antigravity-external-sessions";
import { ClaudeExternalSessions, type ClaudeLiveSession } from "./claude-external-sessions";
import { CodexExternalSessions } from "./codex-external-sessions";
import type { ExternalSessionSource, SourceSession } from "./external-session-source";
import { type OpenFiles, openSessionFiles } from "./open-session-files";
import { fileStamp, oneLine } from "./session-files";
import { runCli, type SessionCli } from "./session-processes";
import {
  clearClaudeReplies,
  giveToOpenClaude,
  queueForCodex,
  replyToAntigravity,
  replyToClaude,
  runCodexQueue,
  takesOpenReplies,
} from "./session-replies";

const logger = createMarionLogger("external-sessions");
const LIST_AGE_MS = 1_500;
const LIVE_TIMEOUT_MS = 5_000;
const ERROR_LENGTH = 300;
const CLAUDE_PLUGIN = "marion-agent-replies";

export interface ExternalSessionsOptions {
  claudeConfigDirectory: string;
  claudeDesktopDirectory: string;
  codexHome: string;
  geminiHome: string;
  claudePluginSource: string;
  resolveCli: (app: ExternalSessionApp) => Promise<SessionCli>;
  openFiles?: () => Promise<OpenFiles | null>;
  openLink: (url: string) => Promise<void>;
}

function failureText(error: unknown): string {
  return oneLine(redactText(error instanceof Error ? error.message : String(error)), ERROR_LENGTH);
}

interface Snapshot {
  sessions: SourceSession[];
  apps: ExternalSessionApp[];
  unread: ExternalSessionApp[];
}

interface RunningReply {
  controller: AbortController;
  last: Promise<void>;
  waiting: number;
}

export class ExternalSessions {
  readonly #options: ExternalSessionsOptions;
  readonly #sources: Readonly<Record<ExternalSessionApp, ExternalSessionSource>>;
  readonly #replies = new Map<string, RunningReply>();
  readonly #errors = new Map<string, string>();
  readonly #copies = new Map<string, SourceSession>();
  readonly #lastRead = new Map<ExternalSessionApp, SourceSession[]>();
  #snapshot: Promise<Snapshot> | null = null;
  #snapshotAt = 0;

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

  async list(): Promise<ExternalSessionList> {
    const [{ sessions, apps }, claudeReplies] = await Promise.all([this.#current(), this.#claudeRepliesOn()]);
    const shown = sessions.slice(0, EXTERNAL_SESSION_LIMIT);
    return {
      sessions: await Promise.all(shown.map((session) => this.#shown(session, claudeReplies))),
      apps,
      claudeReplies,
      truncated: sessions.length > shown.length,
    };
  }

  async read({ id, limit }: ExternalSessionReadInput): Promise<ExternalSessionTranscript> {
    const session = await this.#session(id);
    const [transcript, claudeReplies] = await Promise.all([
      this.#sources[session.app].read(session, limit),
      this.#claudeRepliesOn(),
    ]);
    return {
      session: await this.#shown(session, claudeReplies),
      ...transcript,
      error: this.#errors.get(id) ?? null,
    };
  }

  async reply({ id, text, copy }: ExternalSessionReplyInput): Promise<ExternalSessionReplyResult> {
    this.#snapshot = null;
    const session = await this.#session(id);
    if ((await this.#current()).unread.includes(session.app))
      throw new Error(sourceText("error.externalSession.unread"));
    const way = await this.#way(session, await this.#claudeRepliesOn());
    const cli = await this.#options.resolveCli(session.app);
    this.#errors.delete(id);
    if (copy) {
      if (session.app !== "claude") throw new Error(sourceText("error.externalSession.copyClaudeOnly"));
      const copyId = randomUUID();
      const result = externalSessionId("claude", copyId);
      const now = Date.now();
      this.#copies.set(result, {
        ...session,
        id: result,
        nativeId: copyId,
        origin: "terminal",
        status: "idle",
        open: false,
        createdAt: now,
        updatedAt: now,
      });
      this.#snapshot = null;
      this.#run(result, (signal) => replyToClaude({ cli, session, text, signal }, copyId));
      return { state: "copied", id: result };
    }
    if (session.app === "codex") {
      await queueForCodex({ cli, session, text, signal: AbortSignal.timeout(30_000) });
      if (way === "queue") return { state: "queued", id };
      this.#run(id, (signal) => runCodexQueue(this.#options.codexHome, { cli, session, signal }));
      return { state: "sent", id };
    }
    if (way === "queue") {
      await giveToOpenClaude(this.#inbox(), session, text);
      return { state: "queued", id };
    }
    if (way !== "send") throw new Error(sourceText("error.externalSession.open"));
    const waits = this.#replies.has(id);
    this.#run(id, (signal) =>
      session.app === "claude"
        ? replyToClaude({ cli, session, text, signal }, null)
        : replyToAntigravity(this.#options.geminiHome, { cli, session, text, signal }),
    );
    return { state: waits ? "queued" : "sent", id };
  }

  stop(id: string): void {
    this.#replies.get(id)?.controller.abort();
  }

  stopAll(): void {
    for (const { controller } of this.#replies.values()) controller.abort();
  }

  async open(id: string): Promise<void> {
    const session = await this.#session(id);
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

  async setClaudeReplies(on: boolean): Promise<void> {
    const plugin = this.#plugin();
    if (on) {
      await mkdir(this.#inbox(), { recursive: true, mode: 0o700 });
      await rm(plugin, { recursive: true, force: true });
      await cp(this.#options.claudePluginSource, plugin, { recursive: true });
      return;
    }
    await rm(plugin, { recursive: true, force: true });
    await clearClaudeReplies(this.#inbox());
  }

  #plugin(): string {
    return join(this.#options.claudeConfigDirectory, "skills", CLAUDE_PLUGIN);
  }

  #inbox(): string {
    return join(this.#options.claudeConfigDirectory, CLAUDE_PLUGIN);
  }

  async #claudeRepliesOn(): Promise<boolean> {
    return (await fileStamp(join(this.#plugin(), "hooks", "register.ts"))) !== null;
  }

  async #session(id: string): Promise<SourceSession> {
    const session = (await this.#current()).sessions.find((candidate) => candidate.id === id);
    if (!session) throw new Error(sourceText("error.externalSession.missing"));
    return session;
  }

  async #shown(session: SourceSession, claudeReplies: boolean): Promise<ExternalSession> {
    const { nativeId: _nativeId, settings: _settings, ...shown } = session;
    const replying = this.#replies.has(session.id);
    return {
      ...shown,
      status: replying ? "working" : session.status,
      replying,
      reply: await this.#way(session, claudeReplies),
    };
  }

  async #way(session: SourceSession, claudeReplies: boolean): Promise<ExternalSessionReply> {
    if (!session.open || this.#replies.has(session.id)) return "send";
    if (session.app === "codex") return "queue";
    if (session.app === "antigravity") return "app";
    if (!claudeReplies) return "connect";
    return (await takesOpenReplies(this.#inbox(), session)) ? "queue" : "restart";
  }

  #run(id: string, work: (signal: AbortSignal) => Promise<void>): void {
    const running = this.#replies.get(id) ?? {
      controller: new AbortController(),
      last: Promise.resolve(),
      waiting: 0,
    };
    const { signal } = running.controller;
    running.waiting += 1;
    running.last = running.last
      .then(() => (signal.aborted ? undefined : work(signal)))
      .catch((error: unknown) => {
        if (signal.aborted) return;
        const text = failureText(error);
        logger.warn("A reply to a session of another app failed.", { error: text });
        this.#errors.set(id, text);
      })
      .finally(() => {
        running.waiting -= 1;
        if (running.waiting === 0) this.#replies.delete(id);
        this.#snapshot = null;
      });
    this.#replies.set(id, running);
  }

  #current(): Promise<Snapshot> {
    if (this.#snapshot && Date.now() - this.#snapshotAt < LIST_AGE_MS) return this.#snapshot;
    this.#snapshotAt = Date.now();
    const snapshot = this.#read();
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
          return { app, sessions, unread: openFiles === null && app !== "claude" };
        } catch (error) {
          logger.warn("Marion Agent could not read the sessions of another app.", {
            app,
            error: failureText(error),
          });
          return { app, sessions: this.#lastRead.get(app) ?? [], unread: true };
        }
      }),
    );
    const read = parts.filter((part) => part !== null);
    for (const { sessions } of read) for (const { id } of sessions) this.#copies.delete(id);
    return {
      apps: read.map(({ app }) => app),
      unread: read.flatMap(({ app, unread }) => (unread ? app : [])),
      sessions: [...this.#copies.values(), ...read.flatMap(({ sessions }) => sessions)].sort(
        (left, right) => right.updatedAt - left.updatedAt,
      ),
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
