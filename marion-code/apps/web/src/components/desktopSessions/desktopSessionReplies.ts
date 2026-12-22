import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { m } from "~/i18n/messages";
import {
  EXTERNAL_REPLY_LIMIT,
  replyToExternalSession,
  type ExternalSessionMessage,
  type ExternalSessionReplyResult,
  type ExternalSessionTranscript,
} from "~/lib/externalSessions";

import { settlePendingReplies, type PendingReply } from "./desktopSessions.logic";

export interface DesktopSessionReplies {
  readonly draft: string;
  readonly sending: boolean;
  readonly error: string | null;
  readonly pending: readonly PendingReply[];
}

const EMPTY: DesktopSessionReplies = { draft: "", sending: false, error: null, pending: [] };

const entries = new Map<string, DesktopSessionReplies>();
const listeners = new Set<() => void>();
let replySequence = 0;

export function readDesktopSessionReplies(sessionId: string): DesktopSessionReplies {
  return entries.get(sessionId) ?? EMPTY;
}

function update(sessionId: string, patch: Partial<DesktopSessionReplies>): void {
  entries.set(sessionId, { ...readDesktopSessionReplies(sessionId), ...patch });
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDesktopSessionReplies(sessionId: string): DesktopSessionReplies {
  const read = () => readDesktopSessionReplies(sessionId);
  return useSyncExternalStore(subscribe, read, read);
}

export function setDesktopSessionDraft(sessionId: string, draft: string): void {
  update(sessionId, { draft, error: null });
}

export async function sendDesktopSessionReply(input: {
  readonly sessionId: string;
  readonly copy: boolean;
  readonly messages: readonly ExternalSessionMessage[];
}): Promise<ExternalSessionReplyResult | null> {
  const { sessionId, copy, messages } = input;
  const { draft, sending } = readDesktopSessionReplies(sessionId);
  const text = draft.trim();
  if (sending || text === "") return null;
  if (text.length > EXTERNAL_REPLY_LIMIT) {
    update(sessionId, { error: m(msg("This message is too long. Make it shorter.")) });
    return null;
  }
  const sentAt = Date.now();
  update(sessionId, { sending: true, error: null });
  try {
    const result = await replyToExternalSession({ id: sessionId, text, copy });
    update(sessionId, { sending: false, draft: "" });
    update(result.id, {
      pending: [
        ...readDesktopSessionReplies(result.id).pending,
        {
          key: `pending-${++replySequence}`,
          text,
          state: result.state === "queued" ? "queued" : "sent",
          sentAt,
          acceptedAt: Date.now(),
          knownIds: new Set(messages.map((message) => message.id)),
        },
      ],
    });
    return result;
  } catch (error) {
    update(sessionId, {
      sending: false,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export function settleDesktopSessionReplies(
  transcript: ExternalSessionTranscript,
  readStartedAt: number,
): void {
  const sessionId = transcript.session.id;
  const { draft, pending } = readDesktopSessionReplies(sessionId);
  if (pending.length === 0) return;
  const settled = settlePendingReplies(pending, transcript, readStartedAt);
  if (settled.pending.length === pending.length) return;
  update(sessionId, {
    pending: settled.pending,
    draft:
      settled.failedText === null
        ? draft
        : [settled.failedText, draft].filter((text) => text.trim() !== "").join("\n\n"),
  });
}
