import type {
  AgentTaskReadState,
  BranchAgentTaskInput,
  CentralAuthUser,
  ConversationMessageSender,
  ConversationPageAnchor,
  MarkAgentTaskReadInput,
  MarkConversationReadInput,
  MarkConversationUnreadInput,
} from "@openbot/contracts/ipc";
import { conversationMessageSender, SIGNED_OUT_CHANNEL_MEMBER_ID } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentService } from "../backend/agent-service";
import { remoteDecode } from "./remote-service-effects";
import type { TeamStore } from "./team-store";

type LocalPersonAgents = Pick<
  AgentService,
  | "readConversationFor"
  | "readConversationPageFor"
  | "searchConversationMessages"
  | "searchConversationFiles"
  | "listConversationReads"
  | "markConversationRead"
  | "markConversationUnread"
  | "branchTask"
  | "listTaskReads"
  | "markTaskRead"
  | "adoptConversationReads"
  | "channels"
>;

export interface LocalPersonOptions {
  agents: LocalPersonAgents;
  store: Pick<TeamStore, "listMembers">;
  getSignedInUser: () => CentralAuthUser;
}

export class LocalPerson {
  readonly #options: LocalPersonOptions;
  #adoptedReaderKey: string | null = null;

  constructor(options: LocalPersonOptions) {
    this.#options = options;
  }

  readAgentConversation(agentId: string) {
    return remoteDecode(() => this.#currentReaderId()).pipe(
      Effect.flatMap((readerId) => this.#options.agents.readConversationFor(agentId, readerId)),
    );
  }

  readAgentConversationPage(agentId: string, anchor: ConversationPageAnchor = { type: "latest" }, limit = 50) {
    return remoteDecode(() => this.#currentReaderId()).pipe(
      Effect.flatMap((readerId) => this.#options.agents.readConversationPageFor(agentId, readerId, anchor, limit)),
    );
  }

  searchAgentConversationMessages(
    query: string,
    agentId?: string,
    cursor?: string,
    limit = 100,
    includeSideThreads = false,
  ) {
    return this.#options.agents.searchConversationMessages(query, agentId, cursor, limit, includeSideThreads);
  }

  searchAgentConversationFiles(query: string, cursor?: string, limit = 50) {
    return this.#options.agents.searchConversationFiles(query, cursor, limit);
  }

  listAgentConversationReads() {
    return this.#options.agents.listConversationReads(this.#currentReaderId());
  }

  markAgentConversationRead(input: MarkConversationReadInput) {
    return remoteDecode(() => this.#currentReaderId()).pipe(
      Effect.flatMap((readerId) =>
        this.#options.agents.markConversationRead(input.agentId, readerId, input.throughMessageId),
      ),
    );
  }

  markAgentConversationUnread(input: MarkConversationUnreadInput) {
    return remoteDecode(() => this.#currentReaderId()).pipe(
      Effect.flatMap((readerId) =>
        this.#options.agents.markConversationUnread(input.agentId, readerId, input.fromMessageId),
      ),
    );
  }

  branchAgentTask(input: BranchAgentTaskInput) {
    return remoteDecode(() => this.#currentReaderId()).pipe(
      Effect.flatMap((readerId) => this.#options.agents.branchTask(input, readerId)),
    );
  }

  listAgentTaskReads(agentId: string): AgentTaskReadState[] {
    return this.#options.agents.listTaskReads(agentId, this.#currentReaderId());
  }

  markAgentTaskRead(input: MarkAgentTaskReadInput): AgentTaskReadState {
    return this.#options.agents.markTaskRead(input, this.#currentReaderId());
  }

  channelActor(): { id: string; name: string } {
    let user: CentralAuthUser;
    try {
      user = this.#options.getSignedInUser();
    } catch {
      this.#adoptedReaderKey = null;
      return { id: SIGNED_OUT_CHANNEL_MEMBER_ID, name: "You" };
    }
    return { id: this.#currentReaderId(), name: user.name ?? "You" };
  }

  readerMemberId(): string | null {
    return this.#findOwnMemberId();
  }

  conversationSender(): ConversationMessageSender | undefined {
    let user: CentralAuthUser;
    try {
      user = this.#options.getSignedInUser();
    } catch {
      return undefined;
    }
    return conversationMessageSender(this.#currentReaderId(), user.name?.trim() || user.email);
  }

  #currentReaderId(): string {
    const accountReaderId = `local-user:${this.#options.getSignedInUser().id}`;
    const memberId = this.#findOwnMemberId();
    this.#adoptReadsOnce(accountReaderId, memberId);
    return memberId ?? accountReaderId;
  }

  #adoptReadsOnce(accountReaderId: string, memberId: string | null): void {
    const readerKey = `${accountReaderId}\n${memberId ?? ""}`;
    if (this.#adoptedReaderKey === readerKey) return;
    this.#adoptedReaderKey = null;
    const channels = this.#options.agents.channels.store;
    if (!memberId) {
      channels.adoptReads(SIGNED_OUT_CHANNEL_MEMBER_ID, accountReaderId);
    } else {
      this.#options.agents.adoptConversationReads(accountReaderId, memberId);
      channels.adoptReads(accountReaderId, memberId);
      channels.adoptReads(SIGNED_OUT_CHANNEL_MEMBER_ID, memberId);
    }
    this.#adoptedReaderKey = readerKey;
  }

  #findOwnMemberId(): string | null {
    try {
      const email = this.#options.getSignedInUser().email.trim().toLowerCase();
      const member = this.#options.store
        .listMembers()
        .find(
          (candidate) =>
            candidate.email?.trim().toLowerCase() === email || candidate.username.trim().toLowerCase() === email,
        );
      return member && !member.disabled ? member.id : null;
    } catch {
      return null;
    }
  }
}
