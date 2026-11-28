import type {
  AgentTaskReadState,
  BranchAgentTaskInput,
  ConversationMessageSender,
  ConversationPageAnchor,
  MarkAgentTaskReadInput,
  MarkConversationReadInput,
  MarkConversationUnreadInput,
  OwnerProfile,
} from "@openbot/contracts/ipc";
import { conversationMessageSender, SIGNED_OUT_CHANNEL_MEMBER_ID } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import type { AgentService } from "../backend/agent-service";
import { remoteDecode } from "./remote-service-effects";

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
  | "channels"
>;

export interface LocalPersonOptions {
  agents: LocalPersonAgents;
  owner: () => OwnerProfile;
}

export class LocalPerson {
  readonly #options: LocalPersonOptions;
  #adoptedReaderId: string | null = null;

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
    return { id: this.#currentReaderId(), name: this.#options.owner().name ?? "You" };
  }

  readerMemberId(): string | null {
    return null;
  }

  conversationSender(): ConversationMessageSender | undefined {
    return conversationMessageSender(this.#currentReaderId(), this.#options.owner().name?.trim() || "You");
  }

  #currentReaderId(): string {
    const readerId = `local-user:${this.#options.owner().id}`;
    if (this.#adoptedReaderId !== readerId) {
      this.#options.agents.channels.store.adoptReads(SIGNED_OUT_CHANNEL_MEMBER_ID, readerId);
      this.#adoptedReaderId = readerId;
    }
    return readerId;
  }
}
