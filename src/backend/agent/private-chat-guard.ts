import { type AgentSummary, agentPrivateChatEnabled, type SidebarLayoutSnapshot } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { isRecord } from "../protocol";
import { unknownAgentMessage } from "./unknown-agent";

const AGENT_ID_KEY = /agentids?$/iu;
const MAX_ARGUMENT_DEPTH = 8;

const SOLO_REFUSED_TOOLS: ReadonlySet<string> = new Set([
  "create_agent",
  "list_channels",
  "send_to_channel",
  "create_channel",
  "update_channel",
]);

type AgentPrivacy = Pick<AgentSummary, "id" | "privateChat">;

export function agentIdArguments(value: unknown, depth = 0): string[] {
  if (depth > MAX_ARGUMENT_DEPTH) return [];
  if (Array.isArray(value)) return value.flatMap((item) => agentIdArguments(item, depth + 1));
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, item]) => {
    const named = AGENT_ID_KEY.test(key)
      ? typeof item === "string"
        ? [item.trim()]
        : Array.isArray(item)
          ? item.flatMap((entry) => (typeof entry === "string" ? [entry.trim()] : []))
          : []
      : [];
    return [...named, ...agentIdArguments(item, depth + 1)];
  });
}

export function privateChatReaches(sender: AgentPrivacy | undefined, agent: AgentPrivacy): boolean {
  if (sender && agent.id === sender.id) return true;
  if (sender && agentPrivateChatEnabled(sender)) return false;
  return !agentPrivateChatEnabled(agent);
}

export function reachableForPrivateChat<Agent extends AgentPrivacy>(
  senderAgentId: string,
  agents: readonly Agent[],
): Agent[] {
  const sender = agents.find((agent) => agent.id === senderAgentId);
  return agents.filter((agent) => privateChatReaches(sender, agent));
}

export function privateChatSoloText(): string {
  return sourceText("error.backend.privateChatSolo");
}

export function privateChatRefusal(
  tool: string,
  args: unknown,
  senderAgentId: string,
  agents: readonly AgentSummary[],
): string | null {
  const sender = agents.find((agent) => agent.id === senderAgentId);
  const targets = agentIdArguments(args).filter((id) => id !== senderAgentId);
  if (sender && agentPrivateChatEnabled(sender)) {
    return SOLO_REFUSED_TOOLS.has(tool) || targets.length > 0 ? privateChatSoloText() : null;
  }
  const locked = targets.find((id) => agents.some((agent) => agent.id === id && agentPrivateChatEnabled(agent)));
  if (locked === undefined) return null;
  return unknownAgentMessage(
    locked,
    agents.filter((agent) => privateChatReaches(sender, agent) && agent.id !== senderAgentId),
  );
}

export function privateChatLayout(
  layout: SidebarLayoutSnapshot,
  senderAgentId: string,
  agents: readonly AgentPrivacy[],
): SidebarLayoutSnapshot {
  const sender = agents.find((agent) => agent.id === senderAgentId);
  const hidden = new Set(agents.filter((agent) => !privateChatReaches(sender, agent)).map((agent) => agent.id));
  if (hidden.size === 0) return layout;
  return {
    ...layout,
    agentAssignments: Object.fromEntries(Object.entries(layout.agentAssignments).filter(([id]) => !hidden.has(id))),
    agentOrder: layout.agentOrder.filter((id) => !hidden.has(id)),
  };
}

export function lockedAgentIds(senderAgentId: string, agents: readonly AgentPrivacy[]): Set<string> {
  const sender = agents.find((agent) => agent.id === senderAgentId);
  return new Set(agents.filter((agent) => !privateChatReaches(sender, agent)).map((agent) => agent.id));
}
