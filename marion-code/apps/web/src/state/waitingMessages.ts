import {
  shouldRetryThreadOutboxDelivery,
  threadOutboxRetryDelayMs,
} from "@marion-code/client-runtime/state/thread-outbox";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@marion-code/client-runtime/state/runtime";
import type { EnvironmentId, MessageId, ThreadId, WaitingMessage } from "@marion-code/contracts";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";

import { getSshBridge } from "../connection/sshBridge";
import { m } from "../i18n/messages";
import { newCommandId } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { ChatMessage } from "../types";
import { primaryEnvironmentIdAtom } from "./primaryEnvironment";
import { liveShellEnvironmentIdsAtom } from "./shell";
import { threadEnvironment } from "./threads";

const LOAD_RETRY_MS = 2_000;

/** Replies that this Mac keeps until the computer of their chat answers, oldest first. */
export const waitingMessagesAtom = Atom.make<ReadonlyArray<WaitingMessage>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("waiting-messages"),
);

/** The messages that are on their way now, which the owner can no longer take back. */
export const sendingWaitingMessagesAtom = Atom.make<ReadonlyArray<MessageId>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("waiting-messages:sending"),
);

const store = () => getSshBridge()?.waitingMessages;
const read = () => appAtomRegistry.get(waitingMessagesAtom);
const isLive = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(liveShellEnvironmentIdsAtom).has(environmentId);

/** This Mac can only keep messages for another computer: its own server is what stores them. */
export const canKeepMessagesFor = (environmentId: EnvironmentId) =>
  store() !== undefined && appAtomRegistry.get(primaryEnvironmentIdAtom) !== environmentId;

/** A later reply waits too, so that the replies of a chat arrive in the order they were sent. */
export const hasWaitingMessages = (threadId: ThreadId) =>
  read().some((message) => message.threadId === threadId && message.refusal === null);

const put = (message: WaitingMessage) => {
  const messages = read();
  appAtomRegistry.set(
    waitingMessagesAtom,
    messages.some(({ messageId }) => messageId === message.messageId)
      ? messages.map((known) => (known.messageId === message.messageId ? message : known))
      : [...messages, message],
  );
};

const drop = (messageId: MessageId) =>
  appAtomRegistry.set(
    waitingMessagesAtom,
    read().filter((message) => message.messageId !== messageId),
  );

const setSending = (messageId: MessageId, sending: boolean) => {
  const others = appAtomRegistry.get(sendingWaitingMessagesAtom).filter((id) => id !== messageId);
  appAtomRegistry.set(sendingWaitingMessagesAtom, sending ? [...others, messageId] : others);
};

let loading: Promise<void> | null = null;

/** Reads what an earlier run left. Until it succeeds nothing is sent, so that the order holds. */
export function loadWaitingMessages(): Promise<void> {
  const messages = store();
  if (messages === undefined) return Promise.resolve();
  loading ??= (async () => {
    for (;;) {
      try {
        const stored = await messages.list();
        const known = new Set(stored.map(({ messageId }) => messageId));
        appAtomRegistry.set(waitingMessagesAtom, [
          ...stored,
          ...read().filter(({ messageId }) => !known.has(messageId)),
        ]);
        return;
      } catch {
        await new Promise((resolve) => setTimeout(resolve, LOAD_RETRY_MS));
      }
    }
  })();
  return loading;
}

/** Resolves once the message is safe on the disk of this Mac. */
export async function keepWaitingMessage(message: WaitingMessage): Promise<void> {
  const messages = store();
  if (messages === undefined) throw new Error(m(msg("This window cannot keep messages.")));
  await loadWaitingMessages();
  await messages.save(message);
  put(message);
}

/** Null when it already left, or could have. */
export async function takeWaitingMessage(messageId: MessageId): Promise<WaitingMessage | null> {
  const message = read().find((candidate) => candidate.messageId === messageId);
  if (
    message === undefined ||
    (message.tried && message.refusal === null) ||
    appAtomRegistry.get(sendingWaitingMessagesAtom).includes(messageId)
  ) {
    return null;
  }
  setSending(messageId, true);
  try {
    await store()?.remove(messageId);
    drop(messageId);
    return message;
  } finally {
    setSending(messageId, false);
  }
}

/** Sends a refused message again, to the computer that has the chat now. */
export async function retryWaitingMessage(
  messageId: MessageId,
  environmentId: EnvironmentId,
): Promise<void> {
  const message = read().find((candidate) => candidate.messageId === messageId);
  if (message === undefined || message.refusal === null) return;
  const next: WaitingMessage = {
    ...message,
    environmentId,
    // The refusal is this command's stored answer, so a new try needs a new command.
    commandId: newCommandId(),
    tried: false,
    refusal: null,
  };
  await store()?.save(next);
  put(next);
}

const delivering = new Set<EnvironmentId>();
const paused = new Map<EnvironmentId, ReturnType<typeof setTimeout>>();
const failures = new Map<EnvironmentId, number>();

async function send(message: WaitingMessage): Promise<"sent" | "refused" | "later"> {
  const messages = store();
  if (messages === undefined) return "later";
  setSending(message.messageId, true);
  try {
    const tried: WaitingMessage = { ...message, tried: true };
    if (!message.tried) {
      await messages.save(tried);
      put(tried);
    }
    const result = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.startTurn,
      {
        environmentId: message.environmentId,
        input: {
          commandId: message.commandId,
          threadId: message.threadId,
          message: {
            messageId: message.messageId,
            role: "user",
            text: message.text,
            attachments: message.attachments,
            ...(message.context === undefined ? {} : { context: message.context }),
          },
          modelSelection: message.modelSelection,
          titleSeed: message.titleSeed,
          runtimeMode: message.runtimeMode,
          interactionMode: message.interactionMode,
          dispatchMode: "queue",
          ...(message.freshContext ? { freshContext: true } : {}),
          resendAfterSocketLoss: false,
          createdAt: message.createdAt,
        },
      },
      { reportFailure: false },
    );
    if (result._tag === "Success") {
      drop(message.messageId);
      // A file that stays is sent again under the same command, which that computer ignores.
      await messages.remove(message.messageId).catch(() => undefined);
      return "sent";
    }
    const error = squashAtomCommandFailure(result);
    if (isAtomCommandInterrupted(result) || shouldRetryThreadOutboxDelivery(error)) return "later";
    const refused: WaitingMessage = {
      ...tried,
      refusal: error instanceof Error ? error.message : String(error),
    };
    put(refused);
    await messages.save(refused);
    return "refused";
  } catch {
    return "later";
  } finally {
    setSending(message.messageId, false);
  }
}

/** Sends what waits for a computer that answers again: in order, and one at a time. */
export async function deliverWaitingMessages(environmentId: EnvironmentId): Promise<void> {
  if (delivering.has(environmentId) || paused.has(environmentId)) return;
  delivering.add(environmentId);
  try {
    await loadWaitingMessages();
    while (isLive(environmentId)) {
      const messages = read().filter((message) => message.environmentId === environmentId);
      const stopped = new Set(
        messages.filter(({ refusal }) => refusal !== null).map(({ threadId }) => threadId),
      );
      const next = messages.find(({ threadId }) => !stopped.has(threadId));
      if (next === undefined) return;
      if ((await send(next)) !== "later") {
        failures.delete(environmentId);
        continue;
      }
      const attempt = (failures.get(environmentId) ?? 0) + 1;
      failures.set(environmentId, attempt);
      paused.set(
        environmentId,
        setTimeout(() => {
          paused.delete(environmentId);
          void deliverWaitingMessages(environmentId);
        }, threadOutboxRetryDelayMs(attempt)),
      );
      return;
    }
  } finally {
    delivering.delete(environmentId);
  }
}

/** How a waiting message shows in its chat: with the messages that wait for their turn. */
export const waitingChatMessage = (message: WaitingMessage): ChatMessage => ({
  id: message.messageId,
  role: "user",
  text: message.text,
  ...(message.attachments.length === 0
    ? {}
    : {
        attachments: message.attachments.map((attachment, index) => ({
          type: "image" as const,
          id: attachment.id ?? `${message.messageId}-${index}`,
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: attachment.sizeBytes,
          previewUrl: attachment.dataUrl,
        })),
      }),
  ...(message.context === undefined ? {} : { context: message.context }),
  runId: null,
  createdAt: message.createdAt,
  updatedAt: message.createdAt,
  streaming: false,
  inputIntent: "queued_turn",
});
