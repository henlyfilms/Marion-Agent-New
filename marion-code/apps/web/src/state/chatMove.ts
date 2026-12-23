import { parseScopedThreadKey, scopeThreadRef } from "@marion-code/client-runtime/environment";
import {
  runAtomCommand,
  squashAtomCommandFailure,
} from "@marion-code/client-runtime/state/runtime";
import type {
  ChatMoveEnd,
  ChatMovePreview,
  ChatMoveProgress,
  ChatMoveRequest,
  EnvironmentId,
  ProjectId,
  ThreadId,
} from "@marion-code/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import {
  type DraftId,
  finalizePromotedDraftThreadByRef,
  useComposerDraftStore,
} from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { getSshBridge } from "../connection/sshBridge";
import { m } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { threadEnvironment } from "./threads";

const POLL_MS = 400;
const RETRY_MS = 3_000;

/** How the move of a chat goes, for the chats that this window started or found moving. */
export const chatMovesAtom = Atom.make<ReadonlyMap<ThreadId, ChatMoveProgress>>(new Map()).pipe(
  Atom.keepAlive,
  Atom.withLabel("chat-move:progress"),
);

/** The owner decides here when something would stay behind. */
export const chatMoveQuestionAtom = Atom.make<{
  readonly request: ChatMoveRequest;
  readonly preview: ChatMovePreview;
} | null>(null).pipe(Atom.keepAlive, Atom.withLabel("chat-move:question"));

/** Null for a computer that this Mac cannot reach by itself; `end` is null for this Mac. */
export function readChatMoveEnd(
  environmentId: EnvironmentId,
): { readonly end: ChatMoveEnd } | null {
  if (getSshBridge()?.chatMoves === undefined) return null;
  if (appAtomRegistry.get(primaryEnvironmentIdAtom) === environmentId) return { end: null };
  const entry = appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.get(environmentId);
  const profile = entry === undefined ? null : Option.getOrNull(entry.profile);
  return profile?._tag === "SshConnectionProfile" ? { end: profile.target } : null;
}

const show = (threadId: ThreadId, progress: ChatMoveProgress | null) => {
  const next = new Map(appAtomRegistry.get(chatMovesAtom));
  if (progress === null) next.delete(threadId);
  else next.set(threadId, progress);
  appAtomRegistry.set(chatMovesAtom, next);
};

const pause = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const reportFailure = (description: string) =>
  toastManager.add(
    stackedThreadToast({ type: "error", title: m(msg("The chat did not move")), description }),
  );

/** Takes a message that the owner typed but did not send to where the chat is now. */
export function carryTypedMessage(environmentId: EnvironmentId, threadId: ThreadId): void {
  const { draftsByThreadKey, moveComposerContent } = useComposerDraftStore.getState();
  for (const key of Object.keys(draftsByThreadKey)) {
    const from = parseScopedThreadKey(key);
    if (from?.threadId !== threadId || from.environmentId === environmentId) continue;
    moveComposerContent(from, scopeThreadRef(environmentId, threadId));
  }
}

const hasEnded = ({ phase }: ChatMoveProgress) =>
  phase === "done" || phase === "failed" || phase === "cancelled";

const reported = new Set<string>();

const report = (progress: ChatMoveProgress) => {
  if (reported.has(progress.moveId)) return;
  reported.add(progress.moveId);
  const late = progress.late ?? [];
  if (progress.phase === "done" && late.length > 0) {
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: m(msg("Some things did not go along")),
        description: late.map(({ what, why }) => `${what}: ${why}`).join(" "),
        timeout: 0,
      }),
    );
  }
  if (progress.phase === "failed" && progress.error !== null) reportFailure(progress.error.message);
  const kept = progress.arrival?.replacedIn ?? null;
  if (progress.phase === "done" && kept !== null) {
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: m(msg("Some files were different here")),
        description: m(msg`The older versions are kept in ${{ folder: kept }}.`),
      }),
    );
  }
};

const watched = new Set<ThreadId>();

/** Follows a move to its end. Also picks up one that another window or an earlier run started. */
export async function watchChatMove(threadId: ThreadId): Promise<void> {
  const moves = getSshBridge()?.chatMoves;
  if (moves === undefined || watched.has(threadId)) return;
  watched.add(threadId);
  try {
    for (;;) {
      const progress = await moves.status(threadId).catch(() => undefined);
      if (progress === undefined) {
        await pause(RETRY_MS);
        continue;
      }
      if (progress === null) return;
      if (hasEnded(progress)) {
        if (progress.phase === "done" && progress.arrival !== null) {
          carryTypedMessage(progress.arrival.environmentId, progress.arrival.threadId);
        }
        report(progress);
        return;
      }
      show(threadId, progress);
      await pause(POLL_MS);
    }
  } finally {
    watched.delete(threadId);
    show(threadId, null);
  }
}

export async function startChatMove(request: ChatMoveRequest): Promise<void> {
  const moves = getSshBridge()?.chatMoves;
  if (moves === undefined) return;
  try {
    show(request.threadId, await moves.start(request));
    void watchChatMove(request.threadId);
  } catch (error) {
    show(request.threadId, null);
    reportFailure(messageOf(error));
  }
}

/** Moves the chat at once when all of it goes along, else asks first. */
export async function requestChatMove(input: {
  readonly threadId: ThreadId;
  readonly from: ChatMoveEnd;
  readonly to: ChatMoveEnd;
  readonly toLabel: string;
  readonly projectId: ProjectId | null;
}): Promise<void> {
  const moves = getSshBridge()?.chatMoves;
  if (moves === undefined || appAtomRegistry.get(chatMovesAtom).has(input.threadId)) return;
  show(input.threadId, {
    moveId: "",
    threadId: input.threadId,
    title: "",
    toLabel: input.toLabel,
    phase: "preparing",
    waiting: false,
    sentBytes: 0,
    totalBytes: 0,
    left: [],
    error: null,
    arrival: null,
  });
  try {
    const preview = await moves.check(input);
    if (preview.blocked !== null) {
      show(input.threadId, null);
      reportFailure(preview.blocked.message);
    } else if (preview.left.length > 0) {
      show(input.threadId, null);
      appAtomRegistry.set(chatMoveQuestionAtom, { request: input, preview });
    } else {
      await startChatMove(input);
    }
  } catch (error) {
    show(input.threadId, null);
    reportFailure(messageOf(error));
  }
}

/**
 * Starts a new chat on a computer that does not have its project yet: makes the empty chat where the
 * project is and moves it, so that the files go along as for any other chat. Without an answer from
 * that computer, the chat stays here with its message.
 */
export async function startChatElsewhere(input: {
  readonly draftId: DraftId;
  readonly environmentId: EnvironmentId;
  readonly thread: Parameters<typeof threadEnvironment.create.run>[1]["input"];
  readonly to: ChatMoveEnd;
  readonly toLabel: string;
}): Promise<void> {
  const { draftId, environmentId, thread, to, toLabel } = input;
  const here = readChatMoveEnd(environmentId);
  if (here === null) return;
  const created = await runAtomCommand(
    appAtomRegistry,
    threadEnvironment.create,
    { environmentId, input: thread },
    { reportFailure: false },
  );
  if (created._tag === "Failure") {
    reportFailure(messageOf(squashAtomCommandFailure(created)));
    return;
  }
  const ref = scopeThreadRef(environmentId, thread.threadId);
  useComposerDraftStore.getState().moveComposerContent(draftId, ref);
  finalizePromotedDraftThreadByRef(ref);
  await requestChatMove({
    threadId: thread.threadId,
    from: here.end,
    to,
    toLabel,
    projectId: null,
  });
}

const reportProblem = (title: string, error: unknown) =>
  toastManager.add(stackedThreadToast({ type: "error", title, description: messageOf(error) }));

export async function cancelChatMove(moveId: string): Promise<void> {
  try {
    await getSshBridge()?.chatMoves?.cancel(moveId);
  } catch (error) {
    reportProblem(m(msg("Could not cancel the move")), error);
  }
}

/** For a computer that never answers. It may have opened the chat too, so the owner decides. */
export async function openChatHere(moveId: string): Promise<void> {
  try {
    await getSshBridge()?.chatMoves?.openHere(moveId);
  } catch (error) {
    reportProblem(m(msg("Could not open the chat here")), error);
  }
}
