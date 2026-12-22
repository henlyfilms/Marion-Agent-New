import { msg } from "gt-react";
import { useSyncExternalStore } from "react";

import { m } from "~/i18n/messages";
import {
  EXTERNAL_REPLY_LIMIT,
  continueExternalSession,
  type ContinuedThread,
} from "~/lib/externalSessions";
import { randomUUID } from "~/lib/utils";

export interface DesktopSessionReply {
  readonly draft: string;
  readonly sending: boolean;
  readonly error: string | null;
}

const EMPTY: DesktopSessionReply = { draft: "", sending: false, error: null };

const entries = new Map<string, DesktopSessionReply>();
const messageIds = new Map<string, { readonly text: string; readonly messageId: string }>();
const listeners = new Set<() => void>();

export function readDesktopSessionReply(sessionId: string): DesktopSessionReply {
  return entries.get(sessionId) ?? EMPTY;
}

function update(sessionId: string, patch: Partial<DesktopSessionReply>): void {
  entries.set(sessionId, { ...readDesktopSessionReply(sessionId), ...patch });
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDesktopSessionReply(sessionId: string): DesktopSessionReply {
  const read = () => readDesktopSessionReply(sessionId);
  return useSyncExternalStore(subscribe, read, read);
}

export function setDesktopSessionDraft(sessionId: string, draft: string): void {
  update(sessionId, { draft, error: null });
}

/** The same text keeps its message id, so a second try after a lost answer sends it only once. */
function messageIdFor(sessionId: string, text: string): string {
  const last = messageIds.get(sessionId);
  if (last?.text === text) return last.messageId;
  const messageId = randomUUID();
  messageIds.set(sessionId, { text, messageId });
  return messageId;
}

export async function sendDesktopSessionReply(sessionId: string): Promise<ContinuedThread | null> {
  const { draft, sending } = readDesktopSessionReply(sessionId);
  const text = draft.trim();
  if (sending || text === "") return null;
  if (text.length > EXTERNAL_REPLY_LIMIT) {
    update(sessionId, { error: m(msg("This message is too long. Make it shorter.")) });
    return null;
  }
  update(sessionId, { sending: true, error: null });
  try {
    const thread = await continueExternalSession({
      id: sessionId,
      messageId: messageIdFor(sessionId, text),
      text,
    });
    messageIds.delete(sessionId);
    update(sessionId, { sending: false, draft: "" });
    return thread;
  } catch (error) {
    update(sessionId, {
      sending: false,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
