import { sortSidebarChatItems } from "@marion/ui/features/sidebar/sidebar-agent-order";
import type { SidebarChatOrder } from "@marion/ui/features/sidebar/sidebar-types";

export interface SimpleSidebarAgentItem {
  id: string;
  name: string;
  provider?: string | null | undefined;
  executive?: boolean | undefined;
}

export interface SimpleSidebarOrderOptions {
  pinnedIds: ReadonlySet<string>;
  unreadIds: ReadonlySet<string>;
  activityById: ReadonlyMap<string, number>;
}

export function orderSimpleSidebarAgents<T extends SimpleSidebarAgentItem>(
  agents: readonly T[],
  order: SidebarChatOrder,
  options: SimpleSidebarOrderOptions,
): T[] {
  const effectiveOrder: SidebarChatOrder = order === "unread-group" ? "unread-first" : order;
  const sortGroup = (group: readonly T[]): T[] => {
    const items = group.map((agent) => ({
      kind: "agent" as const,
      id: agent.id,
      agent: { name: agent.name, provider: agent.provider ?? "" },
      source: agent,
    }));
    if (effectiveOrder === "manual") {
      return [...group].sort((a, b) => {
        const aUnread = options.unreadIds.has(a.id) ? 1 : 0;
        const bUnread = options.unreadIds.has(b.id) ? 1 : 0;
        if (aUnread !== bUnread) return bUnread - aUnread;
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
      });
    }
    return sortSidebarChatItems(items, effectiveOrder, {
      activityById: options.activityById,
      unreadIds: options.unreadIds,
    }).map((item) => item.source);
  };

  const pinned: T[] = [];
  const regular: T[] = [];
  for (const agent of agents) {
    if (options.pinnedIds.has(agent.id) || agent.executive === true) pinned.push(agent);
    else regular.push(agent);
  }
  return [...sortGroup(pinned), ...sortGroup(regular)];
}

export function stripMarkdownPreview(text: string): string {
  return text
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/`([^`]+)`/gu, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/gu, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
    .replace(/(^|\s)[*_~]{1,3}(?=\S)(.+?)(?<=\S)[*_~]{1,3}(?=\s|[.,!?;:)\]]|$)/gu, "$1$2")
    .replace(/^\s{0,3}#{1,6}\s+/gmu, "")
    .replace(/^\s*[-*+]\s+/gmu, "")
    .replace(/\s+/gu, " ")
    .trim();
}
