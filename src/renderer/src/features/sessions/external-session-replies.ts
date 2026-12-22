import { createStore } from "solid-js";

interface ExternalSessionReply {
  text: string;
  sending: boolean;
  error: string | null;
}

const NO_REPLY: ExternalSessionReply = { text: "", sending: false, error: null };
const [replies, setReplies] = createStore<Record<string, ExternalSessionReply>>({});
const attempts = new Map<string, { text: string; messageId: string }>();

function replyKey(serverId: string, sessionId: string): string {
  return `${serverId}\n${sessionId}`;
}

export function externalSessionReply(serverId: string, sessionId: string): ExternalSessionReply {
  return replies[replyKey(serverId, sessionId)] ?? NO_REPLY;
}

export function changeExternalSessionReply(
  serverId: string,
  sessionId: string,
  change: (reply: ExternalSessionReply) => void,
): void {
  setReplies((all) => {
    const key = replyKey(serverId, sessionId);
    all[key] ??= { ...NO_REPLY };
    change(all[key]);
    if (!all[key].text && !all[key].sending && all[key].error === null) delete all[key];
  });
}

export function externalReplyMessageId(serverId: string, sessionId: string, text: string): string {
  const key = replyKey(serverId, sessionId);
  const last = attempts.get(key);
  if (last?.text === text) return last.messageId;
  const messageId = crypto.randomUUID();
  attempts.set(key, { text, messageId });
  return messageId;
}

export function forgetExternalReplyMessageId(serverId: string, sessionId: string): void {
  attempts.delete(replyKey(serverId, sessionId));
}
