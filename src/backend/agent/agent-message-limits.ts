export const AGENT_MESSAGE_HOP_LIMIT = 8;
export const AGENT_PAIR_MESSAGE_LIMIT = 30;
export const AGENT_PAIR_WINDOW_MS = 10 * 60_000;
const REMEMBERED_MESSAGES = 5_000;

export type AgentMessageBlock =
  | { readonly reason: "self" }
  | { readonly reason: "hops"; readonly hops: number }
  | { readonly reason: "pair-rate"; readonly recipientAgentId: string };

export interface TriggeringMessage {
  readonly messageId: string;
  readonly fromAgent: boolean;
}

function pairKey(first: string, second: string): string {
  return first < second ? `${first}\u0000${second}` : `${second}\u0000${first}`;
}

export class AgentMessageLimits {
  readonly #hops = new Map<string, number>();
  readonly #pairs = new Map<string, number[]>();
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  nextHop(triggers: readonly TriggeringMessage[]): number {
    let hop = 0;
    for (const trigger of triggers) {
      if (!trigger.fromAgent) continue;
      hop = Math.max(hop, this.#hops.get(trigger.messageId) ?? 1);
    }
    return hop + 1;
  }

  resultHop(requestMessageId: string): number {
    return Math.max(0, (this.#hops.get(requestMessageId) ?? 1) - 1);
  }

  check(senderAgentId: string, recipientAgentIds: readonly string[], hop: number): AgentMessageBlock | null {
    if (recipientAgentIds.includes(senderAgentId)) return { reason: "self" };
    if (hop > AGENT_MESSAGE_HOP_LIMIT) return { reason: "hops", hops: AGENT_MESSAGE_HOP_LIMIT };
    const since = this.#now() - AGENT_PAIR_WINDOW_MS;
    for (const recipientAgentId of recipientAgentIds) {
      const sent = this.#recent(pairKey(senderAgentId, recipientAgentId), since);
      if (sent.length >= AGENT_PAIR_MESSAGE_LIMIT) return { reason: "pair-rate", recipientAgentId };
    }
    return null;
  }

  record(senderAgentId: string, recipientAgentIds: readonly string[], messageId: string, hop: number): void {
    const now = this.#now();
    for (const recipientAgentId of recipientAgentIds) {
      const key = pairKey(senderAgentId, recipientAgentId);
      this.#pairs.set(key, [...this.#recent(key, now - AGENT_PAIR_WINDOW_MS), now]);
    }
    this.#hops.set(messageId, hop);
    while (this.#hops.size > REMEMBERED_MESSAGES) {
      const oldest = this.#hops.keys().next();
      if (oldest.done) break;
      this.#hops.delete(oldest.value);
    }
  }

  #recent(key: string, since: number): number[] {
    const kept = (this.#pairs.get(key) ?? []).filter((at) => at > since);
    if (kept.length === 0) this.#pairs.delete(key);
    else this.#pairs.set(key, kept);
    return kept;
  }
}
