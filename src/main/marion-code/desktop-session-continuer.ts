import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import {
  type ExternalSessionApp,
  type ExternalSessionContinueInput,
  type ExternalSessionContinueResult,
  type ExternalSessionHold,
  type ExternalSessionMessage,
  type ExternalSessionThread,
  type ExternalSessionThreadInput,
  isExternalSessionHold,
  parseExternalSessionId,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n";
import { createMarionLogger, redactText, toLogValue } from "@marion/logging";
import { MARION_CODE_PROVIDERS } from "../../backend/agent/coder-relay-rules";
import type {
  ExternalSessionContinuations,
  ExternalSessionSnapshot,
  ExternalSessions,
} from "../../backend/external-sessions/external-sessions";
import type { MarionCodeDispatchInput } from "./marion-code-client";
import type { MarionCodeConnection } from "./marion-code-service";

const logger = createMarionLogger("desktop-session-continuer");

export const DESKTOP_CONTINUATIONS_FILE = "desktop-session-continuations-v1.json";
const DESKTOP_SESSIONS_PATH = "/api/marion-agent/desktop-sessions";
const OPEN_SESSION_PATH = `${DESKTOP_SESSIONS_PATH}/open`;
const TAKE_OVER_PATH = `${DESKTOP_SESSIONS_PATH}/take-over`;
const SAME_CHAT_APPS: ReadonlySet<ExternalSessionApp> = new Set(["claude", "codex"]);
const POSTED_SESSIONS = 200;
const REQUEST_TIMEOUT_MS = 90_000;
const KEPT_CONTINUATIONS = 1_000;
const DELETED_THREAD_ATTEMPTS = 20;
const MESSAGE_LIMIT = 400;
const MESSAGE_LENGTH = 20_000;
const TITLE_LENGTH = 200;
const ENTRY_LENGTH = 40_000;
const STEP_LENGTH = 8_000;
const THREAD_CHECK_MS = 15_000;
const FOLLOWED_LIST_AGE_MS = 10_000;
const CHECKED_THREADS = 100;
const EFFORT = /^[a-z]{1,20}$/u;
const APP_NAMES: Readonly<Record<ExternalSessionApp, string>> = {
  claude: "Claude",
  codex: "ChatGPT",
  antigravity: "Antigravity",
};

export interface DesktopContinuation extends ExternalSessionContinueResult {
  sessionId: string;
  copyId: string | null;
  messageId: string | null;
}

export interface DesktopSessionContinuerOptions {
  readonly connection: () => Promise<MarionCodeConnection | null>;
  readonly dispatch: (input: MarionCodeDispatchInput) => Promise<void>;
  readonly existingThreads: (threadIds: readonly string[]) => Promise<ReadonlySet<string>>;
  readonly path: string;
  readonly spareFolder: () => string;
  readonly home?: string | undefined;
  readonly fetch?: typeof fetch | undefined;
}

export interface SessionPlace {
  cwd: string;
  projectRoot: string | null;
  native: boolean;
}

type SnapshotSource = Pick<ExternalSessions, "snapshot">;

interface OpenedThread extends ExternalSessionContinueResult {
  hold: ExternalSessionHold;
  received: boolean;
}

interface ThreadReply {
  workspaceRoot: string;
  copyId: string | null;
  received: boolean;
}

function decodeContinuation(value: unknown): DesktopContinuation | null {
  if (!isDynamicRecord(value)) return null;
  const { sessionId, threadId, workspaceRoot, copyId, messageId } = value;
  if (!isString(sessionId) || !isString(threadId) || !isString(workspaceRoot)) return null;
  return parseExternalSessionId(sessionId)
    ? {
        sessionId,
        threadId,
        workspaceRoot,
        copyId: isString(copyId) ? copyId : null,
        messageId: isString(messageId) ? messageId : null,
      }
    : null;
}

function decodeFile(text: string): DesktopContinuation[] {
  const entries = JSON.parse(text);
  return Array.isArray(entries) ? entries.flatMap((entry) => decodeContinuation(entry) ?? []) : [];
}

function isMissingFile(error: unknown): boolean {
  return isDynamicRecord(error) && error.code === "ENOENT";
}

async function isFolder(path: string): Promise<boolean> {
  return stat(path).then(
    (entry) => entry.isDirectory(),
    () => false,
  );
}

async function repositoryOf(folder: string): Promise<{ root: string; main: string } | null> {
  let root = resolve(folder);
  while (dirname(root) !== root) {
    const entry = join(root, ".git");
    if (await isFolder(entry)) return { root, main: root };
    const pointer = await readFile(entry, "utf8").catch(() => null);
    if (pointer !== null) {
      const target = /^gitdir:\s*(.+?)\s*$/mu.exec(pointer)?.[1];
      const [main, ...rest] = target ? resolve(root, target).split(`${sep}.git${sep}worktrees${sep}`) : [];
      return { root, main: main && rest.length === 1 && (await isFolder(main)) ? main : root };
    }
    root = dirname(root);
  }
  return null;
}

export async function sessionPlace(
  folder: string | null,
  home: string,
  spareFolder: () => string,
): Promise<SessionPlace> {
  if (folder !== null && (await isFolder(folder))) {
    const repository = await repositoryOf(folder);
    const linked = repository !== null && repository.main !== repository.root;
    return { cwd: folder, projectRoot: linked ? repository.main : null, native: true };
  }
  let parent = folder === null ? home : dirname(resolve(folder));
  while (parent.startsWith(home + sep) && !(await isFolder(parent))) parent = dirname(parent);
  const repository = parent.startsWith(home + sep) ? await repositoryOf(parent) : null;
  if (repository?.main.startsWith(home + sep)) return { cwd: repository.main, projectRoot: null, native: false };
  const spare = spareFolder();
  await mkdir(spare, { recursive: true });
  return { cwd: spare, projectRoot: null, native: false };
}

function validTime(time: number | null): number | null {
  return time === null || Number.isNaN(new Date(time).getTime()) ? null : time;
}

function transcriptMessages({ session, transcript }: ExternalSessionSnapshot): {
  messages: { role: "user" | "assistant"; text: string; createdAt: string }[];
  earlier: boolean;
} {
  let at = validTime(session.createdAt) ?? 0;
  const messages = transcript.messages.flatMap((message) => {
    at = validTime(message.at) ?? at;
    if ((message.type !== "user" && message.type !== "assistant") || !message.text.trim()) return [];
    const text = redactText(message.text).slice(0, MESSAGE_LENGTH);
    return [{ role: message.type, text, createdAt: new Date(at).toISOString() }];
  });
  return { messages: messages.slice(-MESSAGE_LIMIT), earlier: transcript.earlier || messages.length > MESSAGE_LIMIT };
}

function sameChat({ session }: ExternalSessionSnapshot, place: SessionPlace): boolean {
  return place.native && session.parentId === null && SAME_CHAT_APPS.has(session.app);
}

function isCopy(entry: DesktopContinuation | undefined): boolean {
  return entry?.threadId.startsWith("desktop-app:") === true;
}

function sessionBody(session: ExternalSessionSnapshot["session"], place: SessionPlace) {
  const { instanceId, effortOption } = MARION_CODE_PROVIDERS[session.app];
  const { effort } = session.settings;
  return {
    provider: instanceId,
    providerSessionId: session.nativeId,
    appName: APP_NAMES[session.app],
    cwd: place.cwd,
    ...(place.projectRoot === null ? {} : { projectRoot: place.projectRoot }),
    ...(session.model ? { model: session.model.slice(0, TITLE_LENGTH) } : {}),
    ...(effortOption !== null && effort !== null && EFFORT.test(effort)
      ? { modelOptions: [{ id: effortOption, value: effort }] }
      : {}),
    ...(session.title ? { title: redacted(session.title, TITLE_LENGTH) } : {}),
  };
}

function redacted(text: string, limit: number): string {
  return redactText(text).slice(0, limit);
}

function historyEntry(message: ExternalSessionMessage): DynamicRecord {
  const cut = (text: string | null) => text && redacted(text, STEP_LENGTH);
  switch (message.type) {
    case "user":
    case "assistant":
      return { ...message, text: redacted(message.text, ENTRY_LENGTH) };
    case "steps":
      return {
        ...message,
        steps: message.steps.map((step) => ({
          ...step,
          title: redacted(step.title, STEP_LENGTH),
          detail: cut(step.detail),
          output: cut(step.output),
        })),
      };
    case "plan":
      return {
        ...message,
        intro: cut(message.intro),
        items: message.items.map((item) => ({ ...item, text: redacted(item.text, STEP_LENGTH) })),
      };
    case "report":
      return { ...message, title: cut(message.title), text: redacted(message.text, ENTRY_LENGTH) };
    case "question":
      return {
        ...message,
        questions: message.questions.map(({ question, options, answer }) => ({
          question: redacted(question, STEP_LENGTH),
          options: options.map((option) => redacted(option, STEP_LENGTH)),
          answer: cut(answer),
        })),
      };
    case "recap":
      return { ...message, text: redacted(message.text, ENTRY_LENGTH), ask: cut(message.ask) };
    case "notice":
      return { ...message, text: cut(message.text) };
  }
}

function historyEntries({ session, transcript }: ExternalSessionSnapshot): {
  entries: DynamicRecord[];
  earlier: boolean;
} {
  let time = validTime(session.createdAt) ?? 0;
  const entries = transcript.messages.map((message) => {
    time = validTime(message.at) ?? time;
    const { at: _at, ...entry } = historyEntry(message);
    const origin = transcript.origins[message.id];
    return { ...entry, createdAt: new Date(time).toISOString(), ...(origin === undefined ? {} : { origin }) };
  });
  return { entries: entries.slice(-MESSAGE_LIMIT), earlier: transcript.earlier || entries.length > MESSAGE_LIMIT };
}

export class DesktopSessionContinuer implements ExternalSessionContinuations {
  readonly #options: DesktopSessionContinuerOptions;
  readonly #fetch: typeof fetch;
  readonly #entries = new Map<string, DesktopContinuation>();
  readonly #running = new Map<string, Promise<ExternalSessionContinueResult>>();
  readonly #posted = new Map<string, { version: string; threadId: string }>();
  #copies = new Set<string>();
  #deleted: ReadonlySet<string> = new Set();
  #checkedAt = 0;
  #writes: Promise<void> = Promise.resolve();

  constructor(options: DesktopSessionContinuerOptions) {
    this.#options = options;
    this.#fetch = options.fetch ?? fetch;
  }

  async load(): Promise<void> {
    try {
      for (const entry of decodeFile(await readFile(this.#options.path, "utf8"))) this.#keep(entry);
    } catch (error) {
      if (!isMissingFile(error)) logger.warn("Could not read the continued sessions of other apps.", toLogValue(error));
    }
  }

  readonly copies = (): ReadonlySet<string> => this.#copies;

  readonly of = (sessionId: string): ExternalSessionContinueResult | null => {
    const entry = [...this.#entries.values()]
      .reverse()
      .find((candidate) => candidate.sessionId === sessionId && !this.#deleted.has(candidate.threadId));
    return entry ? { workspaceRoot: entry.workspaceRoot, threadId: entry.threadId } : null;
  };

  checkThreads(now = Date.now()): Promise<void> {
    const threadIds = [...this.#entries.keys()].slice(-CHECKED_THREADS);
    if (threadIds.length === 0 || now - this.#checkedAt < THREAD_CHECK_MS) return Promise.resolve();
    this.#checkedAt = now;
    return this.#options.existingThreads(threadIds).then(
      (existing) => {
        this.#deleted = new Set(threadIds.filter((threadId) => !existing.has(threadId)));
      },
      () => undefined,
    );
  }

  async thread(sessions: SnapshotSource, { id, follow }: ExternalSessionThreadInput): Promise<ExternalSessionThread> {
    const snapshot = await sessions.snapshot(id, follow ? FOLLOWED_LIST_AGE_MS : undefined);
    const place = await this.#place(snapshot);
    if (!sameChat(snapshot, place) || historyEntries(snapshot).entries.length === 0)
      return { thread: null, hold: "free" };
    const opened = await this.#open(await this.#connected(), snapshot, place, { follow });
    if (opened === null) return { thread: null, hold: "free" };
    return { thread: { workspaceRoot: opened.workspaceRoot, threadId: opened.threadId }, hold: opened.hold };
  }

  async takeOver(sessions: SnapshotSource, id: string): Promise<ExternalSessionThread> {
    const { thread } = await this.thread(sessions, { id, follow: true });
    if (thread === null) return { thread, hold: "free" };
    const reply = await this.#post(await this.#connected(), TAKE_OVER_PATH, { threadId: thread.threadId });
    if (!isDynamicRecord(reply) || !isExternalSessionHold(reply.hold)) throw this.#failure("take-over");
    return { thread, hold: reply.hold };
  }

  continue(sessions: SnapshotSource, input: ExternalSessionContinueInput): Promise<ExternalSessionContinueResult> {
    const running = this.#running.get(input.messageId);
    if (running) return running;
    const work = this.#continue(sessions, input).finally(() => this.#running.delete(input.messageId));
    this.#running.set(input.messageId, work);
    return work;
  }

  #place({ session }: ExternalSessionSnapshot): Promise<SessionPlace> {
    return sessionPlace(session.folder, this.#options.home ?? homedir(), this.#options.spareFolder);
  }

  async #connected(): Promise<MarionCodeConnection> {
    const connection = await this.#options.connection();
    if (connection === null) throw new Error(sourceText("error.externalSession.marionCode"));
    return connection;
  }

  async #open(
    connection: MarionCodeConnection,
    snapshot: ExternalSessionSnapshot,
    place: SessionPlace,
    extra: { messageId: string } | { follow: boolean },
  ): Promise<OpenedThread | null> {
    const { session, version } = snapshot;
    const history = historyEntries(snapshot);
    if (history.entries.length === 0) throw new Error(sourceText("error.externalSession.empty"));
    const body = {
      ...sessionBody(session, place),
      threadId: `desktop-session:${MARION_CODE_PROVIDERS[session.app].instanceId}:${session.nativeId}`,
      origin: session.origin,
      ...extra,
    };
    const posted = this.#posted.get(session.id);
    const send = async (entries: DynamicRecord[]) => {
      const reply = await this.#post(connection, OPEN_SESSION_PATH, { ...body, ...history, entries });
      if (isDynamicRecord(reply) && reply.status === "gone") return null;
      if (
        !isDynamicRecord(reply) ||
        !isString(reply.threadId) ||
        !isString(reply.workspaceRoot) ||
        !isExternalSessionHold(reply.hold)
      )
        throw this.#failure(session.app);
      return {
        threadId: reply.threadId,
        workspaceRoot: reply.workspaceRoot,
        hold: reply.hold,
        received: reply.messageReceived === true,
        synced: reply.synced === true,
      };
    };
    const known = posted?.version === version ? posted.threadId : null;
    let opened = await send(known === null ? history.entries : []);
    if (known !== null && opened?.threadId !== known) opened = await send(history.entries);
    this.#posted.delete(session.id);
    if (opened === null) return null;
    if (opened.synced) this.#posted.set(session.id, { version, threadId: opened.threadId });
    for (const old of this.#posted.keys()) {
      if (this.#posted.size <= POSTED_SESSIONS) break;
      this.#posted.delete(old);
    }
    return opened;
  }

  async copy(sessions: SnapshotSource, id: string): Promise<ExternalSessionContinueResult> {
    const snapshot = await sessions.snapshot(id);
    if (snapshot.session.parentId !== null) throw this.#failure(snapshot.session.app);
    const place = await this.#place(snapshot);
    const messageId = randomUUID();
    const { threadId, workspaceRoot, copyId } = await this.#copy(await this.#connected(), snapshot, place, messageId);
    this.#keep({ sessionId: snapshot.session.id, threadId, workspaceRoot, copyId, messageId });
    await this.#save();
    return { workspaceRoot, threadId };
  }

  async #continue(
    sessions: SnapshotSource,
    { id, messageId, text }: ExternalSessionContinueInput,
  ): Promise<ExternalSessionContinueResult> {
    const snapshot = await sessions.snapshot(id);
    const { session } = snapshot;
    if (session.parentId !== null) throw this.#failure(session.app);
    const place = await this.#place(snapshot);
    const connection = await this.#connected();
    const tried = [...this.#entries.values()].find(
      (entry) => entry.sessionId === session.id && entry.messageId === messageId,
    );
    if (!isCopy(tried) && sameChat(snapshot, place)) {
      const opened = await this.#open(connection, snapshot, place, { messageId });
      if (opened === null) throw this.#failure(session.app);
      return this.#send(session.id, { messageId, text }, { ...opened, copyId: null });
    }
    const copied = await this.#copy(connection, snapshot, place, messageId, tried?.threadId);
    return this.#send(session.id, { messageId, text }, copied);
  }

  async #copy(
    connection: MarionCodeConnection,
    snapshot: ExternalSessionSnapshot,
    place: SessionPlace,
    messageId: string,
    triedThread?: string,
  ): Promise<ThreadReply & { threadId: string }> {
    const { session } = snapshot;
    const history = transcriptMessages(snapshot);
    if (history.messages.length === 0) throw new Error(sourceText("error.externalSession.empty"));
    const body = { ...sessionBody(session, place), native: place.native, ...history, messageId };
    const base = `desktop-app:${body.provider}:${session.nativeId}:${snapshot.version.slice(0, 16)}`;
    const threadIds = new Set(triedThread === undefined ? [] : [triedThread]);
    for (let attempt = 1; attempt <= DELETED_THREAD_ATTEMPTS; attempt += 1)
      threadIds.add(attempt === 1 ? base : `${base}:${attempt}`);
    for (const threadId of threadIds) {
      const thread = await this.#thread(connection, { ...body, threadId });
      if (thread === null) continue;
      const copyId = thread.copyId ?? this.#entries.get(threadId)?.copyId ?? null;
      return { ...thread, threadId, copyId };
    }
    throw new Error(sourceText("error.externalSession.marionCode"));
  }

  async #send(
    sessionId: string,
    { messageId, text }: Pick<ExternalSessionContinueInput, "messageId" | "text">,
    { threadId, workspaceRoot, copyId, received }: ThreadReply & { threadId: string },
  ): Promise<ExternalSessionContinueResult> {
    this.#keep({ sessionId, threadId, workspaceRoot, copyId, messageId });
    await this.#save();
    if (!received)
      await this.#options.dispatch({
        threadId,
        messageId,
        text,
        dispatchMode: { type: "queue_after_active" },
        sender: "owner",
      });
    return { workspaceRoot, threadId };
  }

  #failure(place: string): Error {
    logger.warn("Marion Code gave an answer about a session of another app that is not valid.", { place });
    return new Error(sourceText("error.externalSession.marionCode"));
  }

  async #post(connection: MarionCodeConnection, path: string, body: DynamicRecord): Promise<unknown> {
    const response = await this.#fetch(`${connection.baseUrl}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${connection.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.ok) return response.json();
    logger.warn("Marion Code refused a request about a session of another app.", { path, status: response.status });
    return null;
  }

  async #thread(connection: MarionCodeConnection, body: DynamicRecord): Promise<ThreadReply | null> {
    const reply = await this.#post(connection, DESKTOP_SESSIONS_PATH, body);
    if (isDynamicRecord(reply) && reply.status === "deleted") return null;
    if (isDynamicRecord(reply) && reply.status === "ready" && isString(reply.workspaceRoot))
      return {
        workspaceRoot: reply.workspaceRoot,
        copyId: isString(reply.nativeSessionId) ? reply.nativeSessionId : null,
        received: reply.messageReceived === true,
      };
    throw this.#failure(String(body.provider));
  }

  #keep(entry: DesktopContinuation): void {
    this.#entries.delete(entry.threadId);
    this.#entries.set(entry.threadId, entry);
    for (const old of this.#entries.keys()) {
      if (this.#entries.size <= KEPT_CONTINUATIONS) break;
      this.#entries.delete(old);
    }
    this.#copies = new Set([...this.#entries.values()].flatMap(({ copyId }) => copyId ?? []));
  }

  #save(): Promise<void> {
    this.#writes = this.#writes
      .then(async () => {
        await mkdir(dirname(this.#options.path), { recursive: true });
        const temporary = `${this.#options.path}.tmp`;
        await writeFile(temporary, JSON.stringify([...this.#entries.values()]), { mode: 0o600 });
        await rename(temporary, this.#options.path);
      })
      .catch((error: unknown) => {
        logger.warn("Could not save the continued sessions of other apps.", toLogValue(error));
      });
    return this.#writes;
  }
}
