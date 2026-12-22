import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import {
  type ExternalSessionApp,
  type ExternalSessionContinueInput,
  type ExternalSessionContinueResult,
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
const REQUEST_TIMEOUT_MS = 90_000;
const KEPT_CONTINUATIONS = 1_000;
const DELETED_THREAD_ATTEMPTS = 20;
const MESSAGE_LIMIT = 400;
const MESSAGE_LENGTH = 20_000;
const TITLE_LENGTH = 200;
const THREAD_CHECK_MS = 15_000;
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

export function transcriptMessages({ session, transcript }: ExternalSessionSnapshot): {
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

export class DesktopSessionContinuer implements ExternalSessionContinuations {
  readonly #options: DesktopSessionContinuerOptions;
  readonly #fetch: typeof fetch;
  readonly #entries = new Map<string, DesktopContinuation>();
  readonly #running = new Map<string, Promise<ExternalSessionContinueResult>>();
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

  continue(
    sessions: Pick<ExternalSessions, "snapshot">,
    input: ExternalSessionContinueInput,
  ): Promise<ExternalSessionContinueResult> {
    const running = this.#running.get(input.messageId);
    if (running) return running;
    const work = this.#continue(sessions, input).finally(() => this.#running.delete(input.messageId));
    this.#running.set(input.messageId, work);
    return work;
  }

  async #continue(
    sessions: Pick<ExternalSessions, "snapshot">,
    { id, messageId, text }: ExternalSessionContinueInput,
  ): Promise<ExternalSessionContinueResult> {
    const snapshot = await sessions.snapshot(id);
    const { session } = snapshot;
    const history = transcriptMessages(snapshot);
    if (history.messages.length === 0) throw new Error(sourceText("error.externalSession.empty"));
    const place = await sessionPlace(session.folder, this.#options.home ?? homedir(), this.#options.spareFolder);
    const connection = await this.#options.connection();
    if (connection === null) throw new Error(sourceText("error.externalSession.marionCode"));
    const { instanceId, effortOption } = MARION_CODE_PROVIDERS[session.app];
    const { effort } = session.settings;
    const body = {
      provider: instanceId,
      providerSessionId: session.nativeId,
      appName: APP_NAMES[session.app],
      cwd: place.cwd,
      native: place.native,
      ...(place.projectRoot === null ? {} : { projectRoot: place.projectRoot }),
      ...(session.model ? { model: session.model.slice(0, TITLE_LENGTH) } : {}),
      ...(effortOption !== null && effort !== null && EFFORT.test(effort)
        ? { modelOptions: [{ id: effortOption, value: effort }] }
        : {}),
      ...(session.title ? { title: redactText(session.title).slice(0, TITLE_LENGTH) } : {}),
      ...history,
      messageId,
    };
    const base = `desktop-app:${instanceId}:${session.nativeId}:${snapshot.version.slice(0, 16)}`;
    const tried = [...this.#entries.values()].find(
      (entry) => entry.sessionId === session.id && entry.messageId === messageId,
    );
    const threadIds = new Set(tried ? [tried.threadId] : []);
    for (let attempt = 1; attempt <= DELETED_THREAD_ATTEMPTS; attempt += 1)
      threadIds.add(attempt === 1 ? base : `${base}:${attempt}`);
    for (const threadId of threadIds) {
      const thread = await this.#thread(connection, { ...body, threadId });
      if (thread === null) continue;
      const known = this.#entries.get(threadId);
      this.#keep({
        sessionId: session.id,
        threadId,
        workspaceRoot: thread.workspaceRoot,
        copyId: thread.copyId ?? known?.copyId ?? null,
        messageId,
      });
      await this.#save();
      if (thread.received) return { workspaceRoot: thread.workspaceRoot, threadId };
      await this.#options.dispatch({
        threadId,
        messageId,
        text,
        dispatchMode: { type: "queue_after_active" },
        sender: "owner",
      });
      return { workspaceRoot: thread.workspaceRoot, threadId };
    }
    throw new Error(sourceText("error.externalSession.marionCode"));
  }

  async #thread(connection: MarionCodeConnection, body: DynamicRecord): Promise<ThreadReply | null> {
    const response = await this.#fetch(`${connection.baseUrl}${DESKTOP_SESSIONS_PATH}`, {
      method: "POST",
      headers: { authorization: `Bearer ${connection.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const reply = response.ok ? await response.json() : null;
    if (isDynamicRecord(reply) && reply.status === "deleted") return null;
    if (isDynamicRecord(reply) && reply.status === "ready" && isString(reply.workspaceRoot))
      return {
        workspaceRoot: reply.workspaceRoot,
        copyId: isString(reply.nativeSessionId) ? reply.nativeSessionId : null,
        received: reply.messageReceived === true,
      };
    logger.warn("Marion Code did not continue a session of another app.", {
      status: response.status,
      provider: String(body.provider),
    });
    throw new Error(sourceText("error.externalSession.marionCode"));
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
