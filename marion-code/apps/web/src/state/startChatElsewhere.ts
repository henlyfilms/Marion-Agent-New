import { scopeThreadRef } from "@marion-code/client-runtime/environment";
import {
  type AtomCommandResult,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@marion-code/client-runtime/state/runtime";
import {
  type ChatMoveEnd,
  EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ScopedThreadRef,
  ThreadId,
  type WorktreeSetupSnapshot,
} from "@marion-code/contracts";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-react";

import { countPreparingComposerImages } from "../components/chat/preparingComposerImages";
import { pendingDraftWork } from "../components/chat/pendingDraftWork";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  checkoutPullRequestUrlToLink,
  DraftId,
  finalizePromotedDraftThreadByRef,
  markPromotedDraftThreadByRef,
  restoreFailedDraftThread,
  useComposerDraftStore,
} from "../composerDraftStore";
import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { m } from "../i18n/messages";
import { draftSendGroup } from "../lib/draftThreadGroup";
import { newCommandId, newThreadId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { ensureWorktreeLayoutApproved } from "../worktreeLayoutApproval";
import {
  chatMovesAtom,
  chatMoveStops,
  messageOf,
  pause,
  preparingChatMove,
  readChatMoveEnd,
  reportChatMoveFailure,
  requestChatMove,
  showChatMove,
} from "./chatMove";
import { readThreadShell, waitForThreadShell } from "./entities";
import { threadLaunch } from "./orchestration";
import { threadEnvironment } from "./threads";
import { vcsEnvironment } from "./vcs";

const POLL_MS = 250;
const SETUP_SILENCE_MS = 30_000;

/** What a new worktree starts from. The branch is missing when the owner has not chosen one. */
export interface NewChatWorktree {
  readonly baseBranch: string | null;
  /** Undefined until Git answered. A plain folder starts each repository from its own branch. */
  readonly isGitRepo: boolean | undefined;
  readonly plainBaseBranch: string;
  readonly startFromOrigin: boolean;
  readonly repositories: ReadonlyArray<{ readonly path: string }> | undefined;
}

const orThrow = <A, E>(result: AtomCommandResult<A, E>): A => {
  if (result._tag === "Failure") throw squashAtomCommandFailure(result);
  return result.value;
};

async function baseRefOf(
  environmentId: EnvironmentId,
  cwd: string,
  worktree: NewChatWorktree,
): Promise<string | null> {
  if (worktree.isGitRepo !== false && worktree.baseBranch !== null) return worktree.baseBranch;
  let isGitRepo = worktree.isGitRepo;
  if (isGitRepo === undefined) {
    const status = await runAtomCommand(
      appAtomRegistry,
      vcsEnvironment.refreshLocalStatusForPicker,
      { environmentId, input: { cwd, omitResult: false } },
      { reportFailure: false },
    );
    isGitRepo = status._tag === "Failure" || "omitted" in status.value || status.value.isRepo;
  }
  return isGitRepo ? null : worktree.plainBaseBranch || "HEAD";
}

/** How the setup of a chat's worktree ended, or null when the computer says nothing about it. */
async function worktreeSetupEnd(chat: ScopedThreadRef): Promise<WorktreeSetupSnapshot | null> {
  const setup = vcsEnvironment.worktreeSetup({
    environmentId: chat.environmentId,
    input: { threadId: chat.threadId },
  });
  const release = appAtomRegistry.mount(setup);
  try {
    for (let silence = 0; silence < SETUP_SILENCE_MS; silence += POLL_MS) {
      const snapshot = AsyncResult.getOrElse(appAtomRegistry.get(setup), () => null);
      if (snapshot !== null && snapshot.phase !== "running") return snapshot;
      if (snapshot !== null) silence = 0;
      await pause(POLL_MS);
    }
    return null;
  } finally {
    release();
  }
}

/** Removes the empty chat again, with the worktree that was made for it. */
async function removeEmptyChat(
  chat: ScopedThreadRef,
  cwd: string,
  worktree: "none" | "asked" | WorktreeSetupSnapshot,
): Promise<void> {
  const { environmentId, threadId } = chat;
  const quiet = { reportFailure: false };
  let left = typeof worktree === "string" ? null : worktree;
  if (worktree === "asked") {
    const stopped = await runAtomCommand(
      appAtomRegistry,
      vcsEnvironment.cancelWorktreeSetup,
      { environmentId, input: { threadId } },
      quiet,
    );
    if (stopped._tag === "Success" && !stopped.value.cancelled) left = await worktreeSetupEnd(chat);
  }
  await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.delete,
    { environmentId, input: { threadId } },
    quiet,
  );
  if (left === null || left.phase === "cancelled" || left.worktreePath === null) return;
  await runAtomCommand(appAtomRegistry, vcsEnvironment.discardWorktree, {
    environmentId,
    input: { cwd, path: left.worktreePath, discardChanges: true },
  });
}

const STARTS_KEY = "marion-code:starts-elsewhere:v1";
const Starts = Schema.Array(
  Schema.Struct({ draftId: DraftId, environmentId: EnvironmentId, threadId: ThreadId }),
);
type Start = (typeof Starts.Type)[number];
const NO_STARTS: ReadonlyArray<Start> = [];
const FIND_CHAT_MS = 60_000;

const startLock = (threadId: ThreadId) => `marion-code:start-elsewhere:${threadId}`;

/** Written down until the typed text has its place, in case the window closes before that. */
function rememberStart(start: Start): () => void {
  let isOver = () => {};
  const over = new Promise<void>((resolve) => (isOver = resolve));
  void navigator.locks?.request(startLock(start.threadId), () => over);
  writeLocalStorageValue(STARTS_KEY, (starts) => [...starts, start], NO_STARTS, Starts);
  return () => {
    forgetStart(start.threadId);
    isOver();
  };
}

const forgetStart = (threadId: ThreadId) =>
  writeLocalStorageValue(
    STARTS_KEY,
    (starts) => starts.filter((start) => start.threadId !== threadId),
    NO_STARTS,
    Starts,
  );

/**
 * Brings back the text of new chats whose start stopped because the window closed. It goes to the
 * chat if that is there, else to the draft. A start that another window still runs is left alone.
 */
export async function recoverStartsElsewhere(findChatMs = FIND_CHAT_MS): Promise<void> {
  const recover = async ({ draftId, environmentId, threadId }: Start) => {
    const chat = scopeThreadRef(environmentId, threadId);
    const isThere = await waitForThreadShell(chat, findChatMs);
    const draft = useComposerDraftStore.getState().getDraftSession(draftId);
    if (draft?.promotedTo?.threadId === threadId) {
      if (isThere) finalizePromotedDraftThreadByRef(chat);
      else restoreFailedDraftThread(draftId, draft, newThreadId());
    }
    forgetStart(threadId);
  };
  await Promise.all(
    readLocalStorageValue(STARTS_KEY, NO_STARTS, Starts).map((start) =>
      navigator.locks === undefined
        ? recover(start)
        : navigator.locks.request(startLock(start.threadId), { ifAvailable: true }, (lock) =>
            lock === null ? undefined : recover(start),
          ),
    ),
  );
}

/** What stops a start when the owner cancels it. It says nothing. */
const startCancelled = new Error("The owner cancelled the start.");

const problem = (sentence: string, error: unknown) =>
  new Error(`${sentence} ${messageOf(error)}`.trim());

/**
 * Starts a new chat on a computer that does not have its project yet: makes the empty chat where the
 * project is, with all that the owner chose for it, and moves it. So the files go along as for any
 * other chat. If a choice cannot be kept, nothing starts and the draft stays as it was.
 */
export async function startChatElsewhere(input: {
  readonly draftId: DraftId;
  readonly project: {
    readonly id: ProjectId;
    readonly title: string;
    readonly workspaceRoot: string;
  };
  readonly title: string;
  readonly modelSelection: ModelSelection;
  /** Null for the project folder or a worktree that is there already. */
  readonly worktree: NewChatWorktree | null;
  readonly linkPullRequest: (chat: ScopedThreadRef, url: string) => Promise<void>;
  readonly to: ChatMoveEnd;
  readonly toLabel: string;
}): Promise<void> {
  const { draftId, project, worktree, to, toLabel } = input;
  const readDraft = () => useComposerDraftStore.getState().getDraftSession(draftId);
  const environmentId = readDraft()?.environmentId;
  const here = environmentId === undefined ? null : readChatMoveEnd(environmentId);
  if (environmentId === undefined || here === null) return;

  const baseRef =
    worktree === null ? null : await baseRefOf(environmentId, project.workspaceRoot, worktree);
  if (worktree !== null) {
    if (baseRef === null) {
      reportChatMoveFailure(m(msg("Choose a base branch for the new worktree first.")));
      return;
    }
    const approval = await ensureWorktreeLayoutApproved({
      environmentId,
      projectId: project.id,
      projectTitle: project.title,
    });
    if (approval.status === "cancelled") return;
    if (approval.status === "blocked") {
      reportChatMoveFailure(approval.message);
      return;
    }
  }

  const draft = readDraft();
  if (draft === null || draft.promotedTo || draft.environmentId !== environmentId) return;
  const chat = scopeThreadRef(environmentId, draft.threadId);
  const { threadId } = chat;
  if (appAtomRegistry.get(chatMovesAtom).has(threadId)) return;
  const group = draftSendGroup(draft.group, environmentId);
  const pullRequestUrl = checkoutPullRequestUrlToLink(draft);
  const settings = {
    projectId: draft.projectId,
    title: input.title,
    modelSelection: input.modelSelection,
    runtimeMode: draft.runtimeMode,
    interactionMode: draft.interactionMode,
  };

  let cancelled = false;
  let setup: "none" | "asked" | WorktreeSetupSnapshot = "none";
  const stopId = worktree === null ? "" : `new-worktree:${threadId}`;
  if (worktree !== null) {
    chatMoveStops.set(stopId, async () => {
      cancelled = true;
      await runAtomCommand(
        appAtomRegistry,
        vcsEnvironment.cancelWorktreeSetup,
        { environmentId, input: { threadId } },
        { reportFailure: false },
      );
    });
  }
  const stopIfCancelled = () => {
    if (cancelled || readDraft() === null) throw startCancelled;
  };
  showChatMove(threadId, preparingChatMove(threadId, toLabel, stopId));
  const startIsOver = rememberStart({ draftId, environmentId, threadId });
  markPromotedDraftThreadByRef(chat);
  try {
    if (worktree === null || baseRef === null) {
      const created = await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.create,
        {
          environmentId,
          input: {
            ...settings,
            threadId,
            branch: draft.branch,
            worktreePath: draft.worktreePath,
          },
        },
        { reportFailure: false },
      );
      orThrow(created);
      if (group !== undefined) {
        const joined = await runAtomCommand(
          appAtomRegistry,
          threadEnvironment.setGroup,
          { environmentId, input: { threadId, group } },
          { reportFailure: false },
        );
        if (joined._tag === "Failure") {
          throw problem(
            m(msg("Marion could not add the chat to its group.")),
            squashAtomCommandFailure(joined),
          );
        }
      }
    } else {
      setup = "asked";
      const launched = await runAtomCommand(
        appAtomRegistry,
        threadLaunch,
        {
          environmentId,
          input: {
            ...settings,
            commandId: newCommandId(),
            creationSource: "web",
            threadId,
            workspaceStrategy: {
              type: "worktree",
              baseRef,
              ...(worktree.startFromOrigin ? { startFromOrigin: true } : {}),
              ...(worktree.repositories ? { repositories: worktree.repositories } : {}),
            },
            ...(group === undefined ? {} : { group }),
          },
        },
        { reportFailure: false },
      );
      if (launched._tag === "Failure") {
        throw problem(
          m(msg("Marion could not make the new worktree.")),
          squashAtomCommandFailure(launched),
        );
      }
    }
    stopIfCancelled();
    if (pullRequestUrl !== null) {
      await input.linkPullRequest(chat, pullRequestUrl).catch((error: unknown) => {
        throw problem(m(msg("Marion could not link the pull request.")), error);
      });
    }
    if (setup === "asked") {
      const end = await worktreeSetupEnd(chat);
      stopIfCancelled();
      if (end !== null) setup = end;
      if (end?.phase === "cancelled") throw startCancelled;
      const isReady =
        end === null
          ? (readThreadShell(chat)?.worktreePath ?? null) !== null
          : end.phase === "done" && end.worktreePath !== null;
      if (!isReady) {
        throw problem(m(msg("Marion could not make the new worktree.")), end?.error ?? "");
      }
      const incomplete = (end?.stages ?? []).flatMap(({ status, detail }) =>
        status === "warning" && detail !== null ? [detail] : [],
      );
      if (incomplete.length > 0) {
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: m(msg("Some things are missing in the new worktree")),
            description: incomplete.join(" "),
            timeout: 0,
          }),
        );
      }
    }
    while (pendingDraftWork.has(draftId) || countPreparingComposerImages(draftId) > 0) {
      await pause(POLL_MS);
    }
    stopIfCancelled();
  } catch (error) {
    if (readDraft() !== null) restoreFailedDraftThread(draftId, draft, newThreadId());
    startIsOver();
    if (error !== startCancelled) reportChatMoveFailure(messageOf(error));
    await removeEmptyChat(chat, project.workspaceRoot, setup);
    return;
  } finally {
    chatMoveStops.delete(stopId);
    showChatMove(threadId, null);
  }
  finalizePromotedDraftThreadByRef(chat);
  startIsOver();
  await requestChatMove({ threadId, from: here.end, to, toLabel, projectId: null });
}
