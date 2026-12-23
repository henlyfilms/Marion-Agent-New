import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@marion-code/client-runtime/environment";
import type {
  ChatMoveEnd,
  ChatMovePreview,
  ChatMoveProgress,
  ChatMoveRequest,
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
  ThreadId,
} from "@marion-code/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { type ComposerFileAttachment, useComposerDraftStore } from "../composerDraftStore";
import { environmentCatalog } from "../connection/catalog";
import { getSshBridge } from "../connection/sshBridge";
import { m } from "../i18n/messages";
import { startAttachmentUpload } from "../lib/attachmentUploadQueue";
import { downloadUploadedAttachment } from "../lib/downloadAttachment";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { readPreparedConnection } from "./session";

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

export const showChatMove = (threadId: ThreadId, progress: ChatMoveProgress | null) => {
  const next = new Map(appAtomRegistry.get(chatMovesAtom));
  if (progress === null) next.delete(threadId);
  else next.set(threadId, progress);
  appAtomRegistry.set(chatMovesAtom, next);
};

/** What the chat shows before the move has a number of its own. */
export const preparingChatMove = (
  threadId: ThreadId,
  toLabel: string,
  moveId = "",
): ChatMoveProgress => ({
  moveId,
  threadId,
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

export const pause = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const reportChatMoveFailure = (description: string) =>
  toastManager.add(
    stackedThreadToast({ type: "error", title: m(msg("The chat did not move")), description }),
  );

let openThread: ((thread: ScopedThreadRef) => void) | null = null;

/** Lets a message of this file open a chat. */
export function setChatMoveNavigation(open: (thread: ScopedThreadRef) => void): void {
  openThread = open;
}

const toldKept = new Set<string>();

function tellMessageKept(from: ScopedThreadRef): void {
  const key = scopedThreadKey(from);
  if (toldKept.has(key)) return;
  toldKept.add(key);
  const open = openThread;
  toastManager.add(
    stackedThreadToast({
      type: "warning",
      title: m(msg("Your message is still in the other copy of the chat")),
      description: m(
        msg("Marion could not get its files from there, so the text and the files stay together."),
      ),
      timeout: 0,
      ...(open === null
        ? {}
        : { actionProps: { children: m(msg("Open that copy")), onClick: () => open(from) } }),
    }),
  );
}

/** A file from before a restart of the window: only the computer that has the upload has it. */
const isOnlyUploaded = (file: ComposerFileAttachment, environmentId: EnvironmentId) =>
  file.file === null &&
  file.uploadedAttachmentId !== undefined &&
  file.uploadEnvironmentId !== undefined &&
  file.uploadEnvironmentId !== environmentId;

async function takeMessageAlong(from: ScopedThreadRef, to: ScopedThreadRef): Promise<boolean> {
  const drafts = useComposerDraftStore.getState();
  const filesOf = (target: ScopedThreadRef) => drafts.getComposerDraft(target)?.files ?? [];
  const canUpload = () => readPreparedConnection(to.environmentId) !== null;
  // Files need a new upload there. Before that computer answers, only this copy keeps them safe.
  if (filesOf(from).length > 0 && !canUpload() && readChatMoveEnd(to.environmentId) !== null) {
    return false;
  }
  for (;;) {
    const missing = filesOf(from).filter((file) => isOnlyUploaded(file, to.environmentId));
    if (missing.length === 0) break;
    const blobs = await Promise.all(
      missing.map((file) =>
        downloadUploadedAttachment(file.uploadEnvironmentId!, file.uploadedAttachmentId!),
      ),
    );
    if (blobs.includes(null)) {
      tellMessageKept(from);
      return false;
    }
    missing.forEach(({ id, name, mimeType }, index) =>
      drafts.setFileBytes(from, id, new File([blobs[index]!], name, { type: mimeType })),
    );
  }
  drafts.joinComposerContent(from, to);
  toldKept.delete(scopedThreadKey(from));
  if (!canUpload()) return true;
  for (const file of filesOf(to)) {
    if (file.file === null || file.uploadedAttachmentId !== undefined) continue;
    startAttachmentUpload({ environmentId: to.environmentId, image: file, draftTarget: to });
  }
  return true;
}

const carrying = new Map<string, Promise<boolean>>();

/**
 * Takes a message that the owner typed but did not send to where the chat is now, after what is
 * typed there already. False when a message stays behind, whole, because its files cannot go yet.
 * Text without files is there when this returns, before the promise settles.
 */
export async function carryTypedMessage(
  environmentId: EnvironmentId,
  threadId: ThreadId,
): Promise<boolean> {
  const to = scopeThreadRef(environmentId, threadId);
  const { draftsByThreadKey } = useComposerDraftStore.getState();
  const carried = Object.keys(draftsByThreadKey).map((key) => {
    const from = parseScopedThreadKey(key);
    if (from?.threadId !== threadId || from.environmentId === environmentId) return true;
    const started = carrying.get(key);
    if (started !== undefined) return started;
    const carry = takeMessageAlong(from, to).finally(() => carrying.delete(key));
    carrying.set(key, carry);
    return carry;
  });
  return (await Promise.all(carried)).every(Boolean);
}

const hasEnded = ({ phase }: ChatMoveProgress) =>
  phase === "done" || phase === "failed" || phase === "cancelled";

const reported = new Set<string>();

const report = (progress: ChatMoveProgress) => {
  if (reported.has(progress.moveId)) return;
  reported.add(progress.moveId);
  void getSshBridge()
    ?.chatMoves?.told(progress.moveId)
    .catch(() => undefined);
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
  if (progress.phase === "failed" && progress.error !== null)
    reportChatMoveFailure(progress.error.message);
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

/** Files cannot go before the other computer answers, so this goes on once it does. */
async function carryOnceReachable({
  environmentId,
  threadId,
}: NonNullable<ChatMoveProgress["arrival"]>): Promise<void> {
  while (
    !(await carryTypedMessage(environmentId, threadId)) &&
    readPreparedConnection(environmentId) === null
  ) {
    await pause(RETRY_MS);
  }
}

const finish = (progress: ChatMoveProgress) => {
  if (progress.phase === "done" && progress.arrival !== null) {
    void carryOnceReachable(progress.arrival);
  }
  report(progress);
};

/** Tells how moves ended while no window was open. */
export async function reportEndedChatMoves(): Promise<void> {
  const moves = getSshBridge()?.chatMoves;
  if (moves === undefined) return;
  const ended = await moves.ended().catch(() => []);
  ended.forEach(finish);
}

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
        finish(progress);
        return;
      }
      showChatMove(threadId, progress);
      await pause(POLL_MS);
    }
  } finally {
    watched.delete(threadId);
    showChatMove(threadId, null);
  }
}

export async function startChatMove(request: ChatMoveRequest): Promise<void> {
  const moves = getSshBridge()?.chatMoves;
  if (moves === undefined) return;
  try {
    showChatMove(request.threadId, await moves.start(request));
    void watchChatMove(request.threadId);
  } catch (error) {
    showChatMove(request.threadId, null);
    reportChatMoveFailure(messageOf(error));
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
  showChatMove(input.threadId, preparingChatMove(input.threadId, input.toLabel));
  try {
    const preview = await moves.check(input);
    if (preview.blocked !== null) {
      showChatMove(input.threadId, null);
      reportChatMoveFailure(preview.blocked.message);
    } else if (preview.left.length > 0) {
      showChatMove(input.threadId, null);
      appAtomRegistry.set(chatMoveQuestionAtom, { request: input, preview });
    } else {
      await startChatMove(input);
    }
  } catch (error) {
    showChatMove(input.threadId, null);
    reportChatMoveFailure(messageOf(error));
  }
}

const reportProblem = (title: string, error: unknown) =>
  toastManager.add(stackedThreadToast({ type: "error", title, description: messageOf(error) }));

/** Steps before a move, by the number that the chat shows meanwhile. */
export const chatMoveStops = new Map<string, () => Promise<void>>();

export async function cancelChatMove(moveId: string): Promise<void> {
  const stop = chatMoveStops.get(moveId);
  if (stop !== undefined) return stop();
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
