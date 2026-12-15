import { randomUUID } from "node:crypto";
import { basename, isAbsolute } from "node:path";
import {
  type AgentProviderId,
  type AgentReasoningEffort,
  type AgentSummary,
  agentEditsProjects,
  type ConversationWorkRun,
  type ConversationWorkRunActivity,
  type ConversationWorkRunActivityKind,
  type ConversationWorkRunProvider,
  WORK_RUN_ACTIVITY_DETAIL_LIMIT,
  WORK_RUN_ACTIVITY_LIMIT,
  workRunText,
} from "@marion/contracts/ipc";
import type { DynamicRecord } from "@marion/contracts/runtime-values";
import { createMarionLogger, toLogValue } from "@marion/logging";
import { getArray, getRecord, getString } from "../protocol";
import { projectRepositoryOfEdit } from "./reporter-build-guard";
import { gitRepositoryState, type RepositoryReading, type RepositoryState } from "./repository-state";
import { shellWorkFolders } from "./thread-file-history";
import { type ToolUsage, toolUsage, toThreadItem } from "./thread-items";
import {
  endWorkRun,
  startWorkRun,
  type WorkRunCardConversation,
  type WorkRunCardDatabase,
  writeWorkRunCard,
} from "./work-run-cards";

const logger = createMarionLogger("self-build-runs");

export const SELF_BUILD_PROVIDERS = ["claude", "codex", "antigravity", "opencode", "ollama"] as const;
export type SelfBuildProvider = (typeof SELF_BUILD_PROVIDERS)[number] & ConversationWorkRunProvider;

const NATIVE_SESSION_PROVIDERS: ReadonlySet<SelfBuildProvider> = new Set(["claude", "codex"]);
const SESSION_HISTORY_LIMIT = 50;
const SHELL_TOOL_KINDS: ReadonlySet<string> = new Set(["execute"]);
const WATCHED_REPOSITORY_LIMIT = 8;

const CLAUDE_EDIT_TOOLS: ReadonlySet<string> = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const ACP_EDIT_KINDS: ReadonlySet<string> = new Set(["edit", "delete", "move"]);
const ARGUMENT_PATH_KEYS = ["file_path", "filePath", "path", "notebook_path"] as const;
const FAILED_ITEM_STATUSES: ReadonlySet<string> = new Set(["failed", "declined"]);
const CARD_WRITE_INTERVAL_MS = 1_500;
const EARLY_ITEM_LIMIT = 300;
const TRANSCRIPT_MESSAGE_LIMIT = 400;
const TRANSCRIPT_TEXT_LIMIT = 8_000;
const TRANSCRIPT_TOTAL_LIMIT = 400_000;

const ACTIVITY_KIND: Readonly<Record<ToolUsage["kind"], ConversationWorkRunActivityKind>> = {
  command: "command",
  file_read: "read",
  file_change: "edit",
  web_search: "web",
  web_fetch: "web",
  subagent: "agent",
  image_generation: "other",
  video_generation: "other",
  mcp: "other",
  other: "other",
};

export interface SelfBuildTranscriptMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly createdAt: string;
}

export interface SelfBuildTurn {
  readonly agentId: string;
  readonly publicThreadId: string;
  readonly turnId: string;
  readonly startedAt: string;
}

export interface SelfBuildSession {
  readonly runId: string;
  readonly provider: SelfBuildProvider;
  readonly sessionId: string;
  readonly turn: SelfBuildTurn | null;
  readonly cwd: string;
  readonly repository: string;
  readonly title: string;
  readonly model: string | null;
  readonly effort: AgentReasoningEffort | null;
}

export interface SelfBuildMove {
  readonly session: SelfBuildSession;
  readonly turn: SelfBuildTurn;
  readonly threadId: string;
}

export interface SelfBuildSessionSink {
  threadIdFor(provider: SelfBuildProvider, sessionId: string): string;
  onMoved(listener: (move: SelfBuildMove) => void): void;
  started(session: SelfBuildSession, messages: readonly SelfBuildTranscriptMessage[]): void;
  progress(runId: string, messages: readonly SelfBuildTranscriptMessage[]): void;
  finished(runId: string, messages: readonly SelfBuildTranscriptMessage[]): void;
}

interface SelfBuildRunsOptions {
  conversation: WorkRunCardConversation & { publicThreadId(agentId: string, fallback: string): string };
  database: WorkRunCardDatabase;
  agent(agentId: string): AgentSummary | undefined;
  redact(text: string): string;
  sessions: SelfBuildSessionSink | null;
  repositoryState?: RepositoryState | undefined;
}

interface SeenItem {
  readonly item: DynamicRecord;
  readonly completed: boolean;
  readonly at: string;
}

interface TurnWatch {
  readonly agentId: string;
  readonly provider: SelfBuildProvider;
  readonly cwd: string;
  readonly items: SeenItem[];
  readonly editPaths: Map<string, string[]>;
  readonly baselines: Map<string, Promise<RepositoryReading | null>>;
  readonly startedAtMs: number;
  externalThreadId: string;
  checks: number;
  checked: Promise<void>;
  endStatus: string | null;
}

interface SelfBuildRun {
  readonly agentId: string;
  readonly publicThreadId: string;
  readonly turnId: string;
  session: SelfBuildSession;
  readonly historyKey: string | null;
  earlier: readonly SelfBuildTranscriptMessage[];
  readonly userMessages: SelfBuildTranscriptMessage[];
  readonly activity: Map<string, ConversationWorkRunActivity>;
  readonly transcript: Map<string, { readonly message: SelfBuildTranscriptMessage; readonly tool: boolean }>;
  card: ConversationWorkRun;
  timer: ReturnType<typeof setTimeout> | null;
}

function selfBuildProvider(provider: AgentProviderId): SelfBuildProvider | null {
  return SELF_BUILD_PROVIDERS.find((candidate) => candidate === provider) ?? null;
}

function isShellItem(item: DynamicRecord): boolean {
  if (item.type === "commandExecution") return true;
  if (item.type !== "toolCall") return false;
  const kind = getString(item, "toolKind");
  return kind !== null ? SHELL_TOOL_KINDS.has(kind) : getString(item, "name") === "Bash";
}

function shellFolders(item: DynamicRecord): string[] {
  if (item.type !== "toolCall") return shellWorkFolders({ ...item, status: "completed" });
  const input = getRecord(item, "arguments") ?? getRecord(item, "input");
  const command = getString(item, "command") ?? getString(input, "command") ?? "";
  const cwd = getString(input, "cwd") ?? getString(input, "dir_path");
  return [
    ...shellWorkFolders({ type: "toolCall", name: "Bash", status: "completed", command }),
    ...(cwd !== null && isAbsolute(cwd) ? [cwd] : []),
  ];
}

function failed(item: DynamicRecord): boolean {
  return FAILED_ITEM_STATUSES.has(getString(item, "status") ?? "");
}

function selfBuildEditPaths(item: DynamicRecord, filePaths: readonly unknown[]): string[] {
  if (item.type === "fileChange")
    return getArray(item, "changes").flatMap((change) => {
      const path = getString(change, "path");
      return path === null ? [] : [path];
    });
  if (item.type !== "toolCall") return [];
  const kind = getString(item, "toolKind");
  if (kind !== null ? !ACP_EDIT_KINDS.has(kind) : !CLAUDE_EDIT_TOOLS.has(getString(item, "name") ?? "")) return [];
  const args = getRecord(item, "arguments");
  const named = ARGUMENT_PATH_KEYS.flatMap((key) => {
    const value = getString(args, key);
    return value === null ? [] : [value];
  });
  return [...filePaths.filter((path): path is string => typeof path === "string"), ...named];
}

function toolDetail(item: DynamicRecord): string {
  const parts = [
    getString(item, "name") ?? getString(item, "tool") ?? "",
    getString(item, "command") ?? getString(item, "description") ?? getString(item, "target") ?? "",
    ...getArray(item, "changes").map((change) => getString(change, "path") ?? ""),
  ];
  return parts.filter((part) => part !== "").join(" ");
}

function selfBuildActivity(item: DynamicRecord, completed: boolean): ConversationWorkRunActivity | null {
  const id = getString(item, "id");
  if (id === null || item.type === "reasoning" || item.type === "userMessage") return null;
  const status = !completed ? "running" : failed(item) ? "failed" : "done";
  const entry = (kind: ConversationWorkRunActivityKind, detail: string): ConversationWorkRunActivity | null => {
    const text = workRunText(detail, WORK_RUN_ACTIVITY_DETAIL_LIMIT);
    return text === "" && kind === "note" ? null : { id: id.slice(-200), kind, detail: text, status };
  };
  if (item.type === "agentMessage") return completed ? entry("note", getString(item, "text") ?? "") : null;
  if (item.type === "commandExecution") return entry("command", getString(item, "command") ?? "");
  if (item.type === "fileChange") return entry("edit", toolDetail(item));
  const threadItem = toThreadItem(item);
  const usage = threadItem === null ? null : toolUsage(threadItem);
  if (usage === null) return null;
  return entry(ACTIVITY_KIND[usage.kind], toolDetail(item));
}

function boundedTranscript(messages: readonly SelfBuildTranscriptMessage[]): SelfBuildTranscriptMessage[] {
  const kept: SelfBuildTranscriptMessage[] = [];
  let total = 0;
  for (const message of [...messages].reverse()) {
    if (kept.length >= TRANSCRIPT_MESSAGE_LIMIT || total + message.text.length > TRANSCRIPT_TOTAL_LIMIT) break;
    total += message.text.length;
    kept.unshift(message);
  }
  return kept;
}

export class SelfBuildRuns {
  readonly #options: SelfBuildRunsOptions;
  readonly #watches = new Map<string, TurnWatch>();
  readonly #runs = new Map<string, SelfBuildRun>();
  readonly #histories = new Map<string, readonly SelfBuildTranscriptMessage[]>();
  readonly #repositoryState: RepositoryState;

  constructor(options: SelfBuildRunsOptions) {
    this.#options = options;
    this.#repositoryState = options.repositoryState ?? gitRepositoryState;
    options.sessions?.onMoved((move) => this.#moved(move));
  }

  #moved(move: SelfBuildMove): void {
    const run = [...this.#runs.values()].find((candidate) => candidate.session.runId === move.session.runId);
    if (run) {
      run.session = move.session;
      run.earlier = [];
      this.#write(run, { ...run.card, marionCodeThreadId: move.threadId });
      return;
    }
    try {
      const card = this.#options.conversation
        .ensureSnapshot(move.turn.agentId, move.turn.publicThreadId)
        .messages.find((message) => message.workRun?.id === move.session.runId)?.workRun;
      if (!card) {
        logger.warn("The work card of a moved self-build session is gone.", { runId: move.session.runId });
        return;
      }
      writeWorkRunCard(
        this.#options.conversation,
        this.#options.database,
        { agentId: move.turn.agentId, threadId: move.turn.publicThreadId, turnId: move.turn.turnId },
        { ...card, marionCodeThreadId: move.threadId },
      );
    } catch (error) {
      logger.warn("Could not link a work card to its new Marion Code thread.", toLogValue(error));
    }
  }

  observeItem(
    agentId: string,
    externalThreadId: string,
    turnId: string,
    item: DynamicRecord,
    filePaths: readonly unknown[],
    completed: boolean,
  ): void {
    const run = this.#runs.get(turnId);
    if (run) {
      this.#note(run, { item, completed, at: new Date().toISOString() });
      this.#schedule(run);
      return;
    }
    const watch = this.#watch(agentId, externalThreadId, turnId);
    if (watch === null) return;
    watch.externalThreadId = externalThreadId;
    const seen = { item, completed, at: new Date().toISOString() };
    watch.items.push(seen);
    if (watch.items.length > EARLY_ITEM_LIMIT) watch.items.shift();
    if (isShellItem(item)) this.#followShell(watch, turnId, item, completed);
    const itemId = getString(item, "id") ?? "";
    const paths = [...selfBuildEditPaths(item, filePaths), ...(watch.editPaths.get(itemId) ?? [])];
    if (!completed) {
      if (paths.length > 0) watch.editPaths.set(itemId, paths);
      return;
    }
    watch.editPaths.delete(itemId);
    if (paths.length === 0 || failed(item)) return;
    const repository = projectRepositoryOfEdit(watch.cwd, paths);
    if (repository === null) return;
    this.#watches.delete(turnId);
    this.#start(watch, externalThreadId, turnId, repository);
  }

  endTurn(turnId: string, status: string): void {
    const watch = this.#watches.get(turnId);
    if (watch && watch.checks > 0) watch.endStatus = status;
    else this.#watches.delete(turnId);
    const run = this.#runs.get(turnId);
    if (!run) return;
    this.#runs.delete(turnId);
    if (run.timer !== null) clearTimeout(run.timer);
    run.timer = null;
    const ended = endWorkRun(this.#withActivity(run, true), {
      status: status === "completed" ? "completed" : status === "failed" ? "failed" : "stopped",
      error: null,
    });
    this.#write(run, ended);
    const transcript = this.#transcript(run);
    if (run.historyKey !== null) this.#remember(run.historyKey, transcript);
    this.#options.sessions?.finished(run.session.runId, transcript);
  }

  #remember(key: string, transcript: readonly SelfBuildTranscriptMessage[]): void {
    this.#histories.delete(key);
    this.#histories.set(key, transcript);
    while (this.#histories.size > SESSION_HISTORY_LIMIT) {
      const oldest = this.#histories.keys().next();
      if (oldest.done === true) break;
      this.#histories.delete(oldest.value);
    }
  }

  #watch(agentId: string, externalThreadId: string, turnId: string): TurnWatch | null {
    const existing = this.#watches.get(turnId);
    if (existing) return existing;
    const agent = this.#options.agent(agentId);
    if (!agent || !agentEditsProjects({ roleMode: agent.roleMode })) return null;
    const provider = selfBuildProvider(agent.provider);
    if (provider === null) return null;
    const watch: TurnWatch = {
      agentId,
      provider,
      cwd: agent.workspacePath,
      items: [],
      editPaths: new Map(),
      baselines: new Map(),
      startedAtMs: this.#turnStartedAt(agentId, externalThreadId, turnId),
      externalThreadId: "",
      checks: 0,
      checked: Promise.resolve(),
      endStatus: null,
    };
    this.#watches.set(turnId, watch);
    for (const folder of agent.additionalFolders ?? []) this.#baseline(watch, folder);
    return watch;
  }

  #turnStartedAt(agentId: string, externalThreadId: string, turnId: string): number {
    const publicThreadId = this.#options.conversation.publicThreadId(agentId, externalThreadId);
    const requested = this.#userMessages(agentId, publicThreadId, turnId)
      .map((message) => Date.parse(message.createdAt))
      .filter((time) => !Number.isNaN(time));
    return Math.min(Date.now(), ...requested);
  }

  #baseline(watch: TurnWatch, folder: string): string | null {
    const repository = projectRepositoryOfEdit(watch.cwd, [folder]);
    if (repository === null) return null;
    if (!watch.baselines.has(repository) && watch.baselines.size < WATCHED_REPOSITORY_LIMIT)
      watch.baselines.set(repository, this.#repositoryState(repository, null));
    return watch.baselines.has(repository) ? repository : null;
  }

  #followShell(watch: TurnWatch, turnId: string, item: DynamicRecord, completed: boolean): void {
    for (const folder of shellFolders(item)) this.#baseline(watch, folder);
    if (!completed || watch.baselines.size === 0) return;
    const repositories = [...watch.baselines.keys()];
    watch.checks += 1;
    watch.checked = watch.checked
      .then(() => this.#changedRepository(watch, turnId, repositories))
      .then(
        (changed) => this.#shellChecked(watch, turnId, changed),
        (error: unknown) => {
          logger.warn("Could not compare a repository after a shell command.", toLogValue(error));
          this.#shellChecked(watch, turnId, null);
        },
      );
  }

  async #changedRepository(watch: TurnWatch, turnId: string, repositories: readonly string[]): Promise<string | null> {
    for (const repository of repositories) {
      if (this.#watches.get(turnId) !== watch) return null;
      const before = await watch.baselines.get(repository);
      const after = await this.#repositoryState(repository, watch.startedAtMs);
      if (after === null) continue;
      if (after.changedSince || (before !== null && before !== undefined && after.digest !== before.digest))
        return repository;
    }
    return null;
  }

  #shellChecked(watch: TurnWatch, turnId: string, repository: string | null): void {
    watch.checks -= 1;
    if (this.#watches.get(turnId) !== watch) return;
    if (repository !== null && !this.#runs.has(turnId)) {
      this.#watches.delete(turnId);
      this.#start(watch, watch.externalThreadId, turnId, repository);
      if (watch.endStatus !== null) this.endTurn(turnId, watch.endStatus);
      return;
    }
    if (watch.endStatus !== null && watch.checks === 0) this.#watches.delete(turnId);
  }

  #start(watch: TurnWatch, externalThreadId: string, turnId: string, repository: string): void {
    const agent = this.#options.agent(watch.agentId);
    const publicThreadId = this.#options.conversation.publicThreadId(watch.agentId, externalThreadId);
    const userMessages = this.#userMessages(watch.agentId, publicThreadId, turnId);
    const opening = userMessages[0]?.text.split("\n").find((line) => line.trim() !== "") ?? "";
    const title = opening.trim() || basename(repository);
    const runId = randomUUID().replaceAll("-", "").slice(0, 16);
    const native = NATIVE_SESSION_PROVIDERS.has(watch.provider);
    const historyKey = native ? `${watch.provider}:${externalThreadId}` : null;
    const startedAt = new Date().toISOString();
    const firstRequest = userMessages.reduce<string | null>(
      (earliest, message) => (earliest === null || message.createdAt < earliest ? message.createdAt : earliest),
      null,
    );
    const session: SelfBuildSession = {
      runId,
      provider: watch.provider,
      sessionId: native ? externalThreadId : `${externalThreadId}:${turnId}`,
      turn: {
        agentId: watch.agentId,
        publicThreadId,
        turnId,
        startedAt: firstRequest !== null && firstRequest < startedAt ? firstRequest : startedAt,
      },
      cwd: watch.cwd,
      repository,
      title: agent ? `${agent.name}: ${title}` : title,
      model: agent?.model ?? null,
      effort: agent?.reasoningEffort ?? null,
    };
    const card = startWorkRun({
      id: runId,
      kind: "coder",
      provider: watch.provider,
      model: agent?.model ?? null,
      effort: agent?.reasoningEffort ?? null,
      title,
      folder: repository,
      step: { kind: "start", detail: repository },
    });
    const sessions = this.#options.sessions;
    const run: SelfBuildRun = {
      agentId: watch.agentId,
      publicThreadId,
      turnId,
      session,
      historyKey,
      earlier: historyKey === null ? [] : (this.#histories.get(historyKey) ?? []),
      userMessages,
      activity: new Map(),
      transcript: new Map(),
      card:
        sessions === null
          ? card
          : { ...card, marionCodeThreadId: sessions.threadIdFor(watch.provider, session.sessionId) },
      timer: null,
    };
    for (const seen of watch.items) this.#note(run, seen);
    this.#runs.set(turnId, run);
    this.#write(run, this.#withActivity(run, false));
    sessions?.started(session, this.#transcript(run));
  }

  #userMessages(agentId: string, publicThreadId: string, turnId: string): SelfBuildTranscriptMessage[] {
    try {
      return this.#options.conversation
        .ensureSnapshot(agentId, publicThreadId)
        .messages.filter(
          (message) => message.turnId === turnId && (message.author === "user" || message.author === "agent"),
        )
        .map((message) => ({
          role: "user" as const,
          text: this.#options.redact(message.text).slice(0, TRANSCRIPT_TEXT_LIMIT),
          createdAt: message.createdAt,
        }))
        .filter((message) => message.text.trim() !== "");
    } catch (error) {
      logger.warn("Could not read the request of a self-build turn.", toLogValue(error));
      return [];
    }
  }

  #note(run: SelfBuildRun, seen: SeenItem): void {
    const activity = selfBuildActivity(seen.item, seen.completed);
    if (activity !== null) {
      run.activity.delete(activity.id);
      run.activity.set(activity.id, { ...activity, detail: this.#options.redact(activity.detail) });
      while (run.activity.size > WORK_RUN_ACTIVITY_LIMIT) {
        const oldest = run.activity.keys().next();
        if (oldest.done === true) break;
        run.activity.delete(oldest.value);
      }
    }
    if (!seen.completed || activity === null) return;
    const tool = seen.item.type !== "agentMessage";
    const text = tool ? `${activity.kind}: ${activity.detail}` : (getString(seen.item, "text") ?? "");
    const redacted = this.#options.redact(text).slice(0, TRANSCRIPT_TEXT_LIMIT);
    if (redacted.trim() === "") return;
    run.transcript.set(activity.id, { message: { role: "assistant", text: redacted, createdAt: seen.at }, tool });
  }

  #transcript(run: SelfBuildRun): SelfBuildTranscriptMessage[] {
    const assistant: Array<{ message: SelfBuildTranscriptMessage; tool: boolean }> = [];
    for (const entry of run.transcript.values()) {
      const previous = assistant.at(-1);
      if (previous?.tool && entry.tool)
        previous.message = {
          ...previous.message,
          text: `${previous.message.text}\n${entry.message.text}`.slice(-TRANSCRIPT_TEXT_LIMIT),
        };
      else assistant.push({ ...entry });
    }
    return boundedTranscript([...run.earlier, ...run.userMessages, ...assistant.map((entry) => entry.message)]);
  }

  #withActivity(run: SelfBuildRun, settled: boolean): ConversationWorkRun {
    const activity = [...run.activity.values()].map((entry) =>
      settled && entry.status === "running" ? { ...entry, status: "stopped" as const } : entry,
    );
    return activity.length === 0 ? run.card : { ...run.card, activity };
  }

  #schedule(run: SelfBuildRun): void {
    if (run.timer !== null) return;
    run.timer = setTimeout(() => {
      run.timer = null;
      if (this.#runs.get(run.turnId) !== run) return;
      this.#write(run, this.#withActivity(run, false));
      this.#options.sessions?.progress(run.session.runId, this.#transcript(run));
    }, CARD_WRITE_INTERVAL_MS);
    run.timer.unref?.();
  }

  #write(run: SelfBuildRun, card: ConversationWorkRun): void {
    run.card = card;
    try {
      writeWorkRunCard(
        this.#options.conversation,
        this.#options.database,
        { agentId: run.agentId, threadId: run.publicThreadId, turnId: run.turnId },
        card,
      );
    } catch (error) {
      logger.warn("A self-build work card could not be saved.", toLogValue(error));
    }
  }
}
