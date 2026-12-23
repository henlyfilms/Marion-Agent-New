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
import { environmentCatalog } from "../connection/catalog";
import { getSshBridge } from "../connection/sshBridge";
import { m } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";

const POLL_MS = 400;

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

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

const reportFailure = (description: string) =>
  toastManager.add(
    stackedThreadToast({ type: "error", title: m(msg("The chat did not move")), description }),
  );

const hasEnded = ({ phase }: ChatMoveProgress) =>
  phase === "done" || phase === "failed" || phase === "cancelled";

const report = (progress: ChatMoveProgress) => {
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
      const progress = await moves.status(threadId);
      if (progress === null) return;
      if (hasEnded(progress)) {
        report(progress);
        return;
      }
      show(threadId, progress);
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
  } catch {
    // The window asks again as soon as the chat says that it is still moving.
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
  const { toLabel, ...request } = input;
  show(input.threadId, {
    moveId: "",
    threadId: input.threadId,
    title: "",
    toLabel,
    phase: "preparing",
    waiting: false,
    sentBytes: 0,
    totalBytes: 0,
    left: [],
    error: null,
    arrival: null,
  });
  try {
    const preview = await moves.check(request);
    if (preview.blocked !== null) {
      show(input.threadId, null);
      reportFailure(preview.blocked.message);
    } else if (preview.left.length > 0) {
      show(input.threadId, null);
      appAtomRegistry.set(chatMoveQuestionAtom, { request, preview });
    } else {
      await startChatMove(request);
    }
  } catch (error) {
    show(input.threadId, null);
    reportFailure(messageOf(error));
  }
}

export async function cancelChatMove(moveId: string): Promise<void> {
  try {
    await getSshBridge()?.chatMoves?.cancel(moveId);
  } catch (error) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not cancel the move")),
        description: messageOf(error),
      }),
    );
  }
}
