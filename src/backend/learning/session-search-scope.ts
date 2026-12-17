import { agentMemoryEnabled, agentPrivateChatEnabled, type LearningSettings } from "@marion/contracts/ipc";
import type { ChatSearchScope } from "./learning-store";

export interface ScopeAgent {
  readonly id: string;
  readonly privateChat?: boolean | undefined;
  readonly memory?: boolean | undefined;
}

export interface ScopeChannel {
  readonly id: string;
  readonly archived: boolean;
  readonly isolated?: boolean | undefined;
  readonly members: readonly { readonly agentId: string }[];
}

export interface SessionSearchScopeInput {
  readonly agentId: string;
  readonly settings: Pick<LearningSettings, "channelSearch" | "otherChatsSearch" | "agentsOff">;
  readonly agents: readonly ScopeAgent[];
  readonly channels: readonly ScopeChannel[];
}

export function sessionSearchScope(input: SessionSearchScopeInput): ChatSearchScope {
  const own: ChatSearchScope = { agentId: input.agentId, channelIds: [], directAgentIds: [] };
  const me = input.agents.find((agent) => agent.id === input.agentId);
  if (!me || agentPrivateChatEnabled(me) || !agentMemoryEnabled(me)) return own;
  const channelIds = input.settings.channelSearch
    ? input.channels
        .filter(
          (channel) =>
            !channel.archived &&
            channel.isolated !== true &&
            channel.members.some((member) => member.agentId === me.id),
        )
        .map((channel) => channel.id)
    : [];
  const directAgentIds = input.settings.otherChatsSearch
    ? input.agents
        .filter(
          (agent) =>
            agent.id !== me.id &&
            !agentPrivateChatEnabled(agent) &&
            agentMemoryEnabled(agent) &&
            !input.settings.agentsOff.includes(agent.id),
        )
        .map((agent) => agent.id)
    : [];
  return { agentId: me.id, channelIds, directAgentIds };
}
