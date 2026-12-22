import {
  readExternalSession,
  type ExternalSession,
  type ExternalSessionMessage,
} from "~/lib/externalSessions";

import { firstNewMessageId, latestMessageAt } from "./desktopSessions.logic";

const SEEN_KEY = "marion-code:desktop-sessions-seen:v1";
const SEEN_LIMIT = 300;
const KEPT_CONVERSATIONS = 12;
export const DESKTOP_MESSAGE_PAGE = 100;

export interface DesktopConversation {
  readonly session: ExternalSession;
  readonly version: string;
  readonly workingSince: number | null;
  readonly messages: readonly ExternalSessionMessage[];
  readonly earlier: boolean;
  readonly limit: number;
  readonly newFrom: string | null;
}

const kept = new Map<string, DesktopConversation>();
let seen: Map<string, number> | null = null;

function seenTimes(): Map<string, number> {
  if (seen !== null) return seen;
  seen = new Map();
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(SEEN_KEY) ?? "null");
    if (typeof stored === "object" && stored !== null) {
      for (const [id, at] of Object.entries(stored)) if (typeof at === "number") seen.set(id, at);
    }
  } catch {
    // Broken storage only loses the "New" marks.
  }
  return seen;
}

export function desktopSessionSeenAt(sessionId: string): number | null {
  return seenTimes().get(sessionId) ?? null;
}

function markSeen(sessionId: string, messages: readonly ExternalSessionMessage[]): void {
  const latest = latestMessageAt(messages);
  const times = seenTimes();
  if (latest === null || latest <= (times.get(sessionId) ?? 0)) return;
  times.set(sessionId, latest);
  const newest = [...times].toSorted((left, right) => right[1] - left[1]).slice(0, SEEN_LIMIT);
  try {
    window.localStorage.setItem(SEEN_KEY, JSON.stringify(Object.fromEntries(newest)));
  } catch {
    // Full storage only loses the "New" marks.
  }
}

/** The newest page of a session that was open before. A longer page is read again on request. */
export function keptDesktopConversation(sessionId: string): DesktopConversation | null {
  const known = kept.get(sessionId);
  if (known === undefined || known.limit <= DESKTOP_MESSAGE_PAGE) return known ?? null;
  const messages = known.messages.slice(-DESKTOP_MESSAGE_PAGE);
  const newest: DesktopConversation = {
    ...known,
    messages,
    earlier: known.earlier || known.messages.length > messages.length,
    limit: 0,
  };
  kept.set(sessionId, newest);
  return newest;
}

/** Reads a session and uses the messages again when nothing changed. */
export async function loadDesktopConversation(input: {
  readonly sessionId: string;
  readonly limit: number;
  readonly seenAt: number | null;
}): Promise<DesktopConversation> {
  const { sessionId, limit, seenAt } = input;
  const known = kept.get(sessionId);
  const version = known?.limit === limit ? known.version : null;
  let answer = await readExternalSession({ id: sessionId, limit, version });
  const current = kept.get(sessionId);
  if (answer.content === null && (current?.version !== answer.version || current.limit !== limit)) {
    answer = await readExternalSession({ id: sessionId, limit, version: null });
  }
  const { content, ...facts } = answer;
  const messages = content?.messages ?? current?.messages ?? [];
  const conversation: DesktopConversation = {
    ...facts,
    messages,
    earlier: content?.earlier ?? current?.earlier ?? false,
    limit,
    newFrom: firstNewMessageId(messages, seenAt),
  };
  kept.delete(sessionId);
  kept.set(sessionId, conversation);
  for (const old of kept.keys()) {
    if (kept.size <= KEPT_CONVERSATIONS) break;
    kept.delete(old);
  }
  markSeen(sessionId, messages);
  return conversation;
}
