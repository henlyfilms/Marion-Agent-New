import { createHash } from "node:crypto";
import { type ConversationWorkRun, isConversationWorkRun } from "@marion/contracts/ipc";
import { isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { CODER_PROVIDERS, type CoderProvider, coderRunnerProvider } from "../../backend/agent/coder-relay-rules";

const FOLDER_THREAD_LIMIT = 200;
const WORKTREE_THREAD_LIMIT = 400;
const WORKTREE_RUN_LIMIT = 50;
const THREAD_ID_LIMIT = 300;
const RUN_ID = /^[a-f0-9]{16}$/u;
const BUILDER_BRANCH = /^marion\/builder-[a-f0-9]{16}$/u;

export interface BuilderThreadOrigin {
  conversationThreadId: string;
  turnId: string;
  card: ConversationWorkRun;
}

export interface BuilderWorktree {
  runner: string;
  folder: string;
  runIds: readonly string[];
  branch: string | null;
  baseRef: string | null;
  baseCommit: string | null;
  usedAt: number;
  cleaned: boolean;
}

export interface BuilderThreadEntry {
  threadId: string;
  agentId: string;
  reportedOrdinal: number;
  origin: BuilderThreadOrigin | null;
  worktree: BuilderWorktree | null;
}

export interface BuilderThreadIndex {
  threads: Record<string, BuilderThreadEntry>;
}

export interface BuilderWorktreeRequest {
  agentId: string;
  provider: CoderProvider;
  folder: string;
}

function hash(parts: readonly string[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function folderThreadKey({ agentId, provider, folder }: BuilderWorktreeRequest): string {
  return hash([agentId, coderRunnerProvider(provider), folder]);
}

export function worktreeThreadKey({ agentId, provider, folder }: BuilderWorktreeRequest, runId: string): string {
  return hash([agentId, coderRunnerProvider(provider), folder, "worktree", runId]);
}

function sharedWorktreeKey({ agentId, provider, folder }: BuilderWorktreeRequest): string {
  return hash([agentId, coderRunnerProvider(provider), folder, "worktree"]);
}

export function builderWorktreeBranch(runId: string): string {
  return `marion/builder-${runId}`;
}

export function isBuilderWorktreeBranch(branch: string): boolean {
  return BUILDER_BRANCH.test(branch);
}

function decodeThreadOrigin(value: unknown): BuilderThreadOrigin | null {
  if (!isDynamicRecord(value) || !isString(value.conversationThreadId) || !isString(value.turnId)) return null;
  if (!isConversationWorkRun(value.card)) return null;
  return { conversationThreadId: value.conversationThreadId, turnId: value.turnId, card: value.card };
}

function textOrNull(value: unknown): string | null {
  return isString(value) && value !== "" ? value : null;
}

function decodeWorktree(value: unknown): BuilderWorktree | null {
  if (!isDynamicRecord(value) || !isString(value.runner) || !isString(value.folder)) return null;
  const branch = textOrNull(value.branch);
  return {
    runner: value.runner,
    folder: value.folder,
    runIds: Array.isArray(value.runIds)
      ? value.runIds
          .filter(isString)
          .filter((id) => RUN_ID.test(id))
          .slice(-WORKTREE_RUN_LIMIT)
      : [],
    branch: branch !== null && isBuilderWorktreeBranch(branch) ? branch : null,
    baseRef: textOrNull(value.baseRef),
    baseCommit: textOrNull(value.baseCommit),
    usedAt: typeof value.usedAt === "number" && Number.isFinite(value.usedAt) ? value.usedAt : 0,
    cleaned: value.cleaned === true,
  };
}

function sharedWorktreeOf(
  key: string,
  agentId: string,
  origin: BuilderThreadOrigin | null,
): { key: string; worktree: BuilderWorktree } | null {
  const card = origin?.card;
  const provider = CODER_PROVIDERS.find((candidate) => candidate === card?.provider);
  if (!card?.folder || !provider) return null;
  const request = { agentId, provider, folder: card.folder };
  if (key !== sharedWorktreeKey(request)) return null;
  return {
    key: worktreeThreadKey(request, card.id),
    worktree: {
      runner: coderRunnerProvider(provider),
      folder: card.folder,
      runIds: RUN_ID.test(card.id) ? [card.id] : [],
      branch: null,
      baseRef: null,
      baseCommit: null,
      usedAt: Date.parse(card.startedAt) || 0,
      cleaned: false,
    },
  };
}

export function limitBuilderThreads(threads: Record<string, BuilderThreadEntry>): Record<string, BuilderThreadEntry> {
  const entries = Object.entries(threads);
  const folders = entries.filter(([, entry]) => entry.worktree === null).slice(-FOLDER_THREAD_LIMIT);
  const worktrees = entries.filter(([, entry]) => entry.worktree !== null);
  const surplus = Math.max(0, worktrees.length - WORKTREE_THREAD_LIMIT);
  const dropped = new Set(
    [...worktrees]
      .sort(([, left], [, right]) => {
        const cleaned = Number(right.worktree?.cleaned) - Number(left.worktree?.cleaned);
        return cleaned === 0 ? (left.worktree?.usedAt ?? 0) - (right.worktree?.usedAt ?? 0) : cleaned;
      })
      .slice(0, surplus)
      .map(([key]) => key),
  );
  const kept = new Set([...folders, ...worktrees].map(([key]) => key).filter((key) => !dropped.has(key)));
  return Object.fromEntries(entries.filter(([key]) => kept.has(key)));
}

export function decodeThreadIndex(parsed: unknown): BuilderThreadIndex | null {
  if (!isDynamicRecord(parsed) || parsed.version !== 1 || !isDynamicRecord(parsed.threads)) return null;
  const threads: Record<string, BuilderThreadEntry> = {};
  for (const [key, entry] of Object.entries(parsed.threads)) {
    if (!/^[a-f0-9]{64}$/u.test(key) || !isDynamicRecord(entry)) continue;
    const { threadId, agentId, reportedOrdinal } = entry;
    if (!isString(threadId) || threadId.length === 0 || threadId.length > THREAD_ID_LIMIT || !isString(agentId))
      continue;
    const origin = decodeThreadOrigin(entry.origin);
    const worktree = decodeWorktree(entry.worktree);
    const shared = worktree === null ? sharedWorktreeOf(key, agentId, origin) : null;
    threads[shared?.key ?? key] = {
      threadId,
      agentId,
      reportedOrdinal: typeof reportedOrdinal === "number" && Number.isFinite(reportedOrdinal) ? reportedOrdinal : 0,
      origin,
      worktree: worktree ?? shared?.worktree ?? null,
    };
  }
  return { threads: limitBuilderThreads(threads) };
}

export interface KnownBuilderThread {
  key: string;
  entry: BuilderThreadEntry;
}

export function worktreeThreadOfRun(
  { threads }: BuilderThreadIndex,
  agentId: string,
  runId: string,
): KnownBuilderThread | null {
  for (const [key, entry] of Object.entries(threads))
    if (entry.agentId === agentId && entry.worktree?.runIds.includes(runId)) return { key, entry };
  return null;
}

export function newestWorktreeThread(
  { threads }: BuilderThreadIndex,
  request: BuilderWorktreeRequest,
  busy: (threadId: string) => boolean,
): KnownBuilderThread | null {
  const runner = coderRunnerProvider(request.provider);
  let newest: (KnownBuilderThread & { usedAt: number }) | null = null;
  for (const [key, entry] of Object.entries(threads)) {
    const { worktree } = entry;
    if (!worktree || entry.agentId !== request.agentId) continue;
    if (worktree.runner !== runner || worktree.folder !== request.folder || busy(entry.threadId)) continue;
    if (newest === null || worktree.usedAt >= newest.usedAt) newest = { key, entry, usedAt: worktree.usedAt };
  }
  if (newest) return newest;
  const key = sharedWorktreeKey(request);
  const entry = threads[key];
  return entry && !busy(entry.threadId) ? { key, entry } : null;
}

export function usedWorktree(
  previous: BuilderWorktree | null,
  run: BuilderWorktreeRequest & { runId: string },
  created: { baseRef: string; baseCommit: string | null } | null,
  usedAt: number,
): BuilderWorktree {
  return {
    runner: coderRunnerProvider(run.provider),
    folder: run.folder,
    runIds: [...(previous?.runIds ?? []).filter((id) => id !== run.runId), run.runId].slice(-WORKTREE_RUN_LIMIT),
    branch: created ? builderWorktreeBranch(run.runId) : (previous?.branch ?? null),
    baseRef: created?.baseRef ?? previous?.baseRef ?? null,
    baseCommit: created?.baseCommit ?? previous?.baseCommit ?? null,
    usedAt,
    cleaned: false,
  };
}
