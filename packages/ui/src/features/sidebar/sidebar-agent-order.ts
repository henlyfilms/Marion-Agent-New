import { SIDEBAR_UNASSIGNED_SECTION_ID, type SidebarLayoutSnapshot } from "@marion/contracts/ipc";
import { type SidebarPinnedItem, withExecutiveFirst } from "./sidebar-pins";
import type { SidebarChatOrder } from "./sidebar-types";

export function sortByLayoutOrder<T extends { id: string }>(items: readonly T[], agentOrder: readonly string[]): T[] {
  const orderIndex = new Map(agentOrder.map((chatId, index) => [chatId, index]));
  const naturalIndex = new Map(items.map((item, index) => [item.id, index]));
  const position = (item: T) => orderIndex.get(item.id) ?? agentOrder.length + (naturalIndex.get(item.id) ?? 0);
  return [...items].sort((left, right) => position(left) - position(right));
}

export function sidebarSectionResolver(layout: SidebarLayoutSnapshot): (chatId: string) => string {
  const sectionIds = new Set(layout.sections.map((section) => section.id));
  const orderedSectionIds = new Set(layout.order);
  return (chatId) => {
    const assigned = layout.agentAssignments[chatId];
    return assigned && sectionIds.has(assigned) && orderedSectionIds.has(assigned)
      ? assigned
      : SIDEBAR_UNASSIGNED_SECTION_ID;
  };
}

export function sidebarAgentOrder<T extends { id: string; executive?: boolean | undefined }>(
  agents: readonly T[],
  view: {
    layout: SidebarLayoutSnapshot;
    pinnedItems: readonly SidebarPinnedItem[];
    hiddenAgentIds: ReadonlySet<string>;
  },
): T[] {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const pinned: T[] = [];
  const pinnedIds = new Set<string>();
  const executiveId = agents.find((agent) => agent.executive === true)?.id ?? null;
  for (const ref of withExecutiveFirst(view.pinnedItems, executiveId)) {
    const agent = ref.kind === "agent" ? byId.get(ref.id) : undefined;
    if (!agent || view.hiddenAgentIds.has(agent.id) || pinnedIds.has(agent.id)) continue;
    pinned.push(agent);
    pinnedIds.add(agent.id);
  }
  const listed = sortByLayoutOrder(
    agents.filter((agent) => !view.hiddenAgentIds.has(agent.id) && !pinnedIds.has(agent.id)),
    view.layout.agentOrder,
  );
  const sectionOf = sidebarSectionResolver(view.layout);
  const bySection = new Map<string, T[]>();
  for (const agent of listed) {
    const sectionId = sectionOf(agent.id);
    const group = bySection.get(sectionId);
    if (group) group.push(agent);
    else bySection.set(sectionId, [agent]);
  }
  const hidden = sortByLayoutOrder(
    agents.filter((agent) => view.hiddenAgentIds.has(agent.id)),
    view.layout.agentOrder,
  );
  const sectionIds = [...new Set([...view.layout.order, ...bySection.keys()])];
  return [...pinned, ...sectionIds.flatMap((sectionId) => bySection.get(sectionId) ?? []), ...hidden];
}

export type SortableSidebarChatItem =
  | { kind: "agent"; id: string; agent: { name: string; provider: string } }
  | { kind: "channel"; id: string; channel: { name: string } };

function sidebarChatDisplayName(item: SortableSidebarChatItem): string {
  return (item.kind === "agent" ? item.agent.name : item.channel.name).trim();
}

function compareDisplayName(left: SortableSidebarChatItem, right: SortableSidebarChatItem): number {
  const nameDiff = sidebarChatDisplayName(left).localeCompare(sidebarChatDisplayName(right), undefined, {
    sensitivity: "base",
    numeric: true,
  });
  if (nameDiff !== 0) return nameDiff;
  return left.id.localeCompare(right.id);
}

function sidebarChatProviderRank(item: SortableSidebarChatItem): { group: number; provider: string } {
  if (item.kind !== "agent") return { group: 1, provider: "" };
  const provider = String(item.agent.provider ?? "")
    .trim()
    .toLowerCase();
  return { group: 0, provider };
}

export function sortSidebarChatItems<T extends SortableSidebarChatItem>(
  items: readonly T[],
  order: SidebarChatOrder,
  options: {
    activityById?: ReadonlyMap<string, number> | undefined;
    unreadIds?: ReadonlySet<string> | undefined;
  } = {},
): T[] {
  if (order === "manual" || order === "unread-group") return [...items];
  if (order === "name") return [...items].sort(compareDisplayName);
  if (order === "provider") {
    return [...items].sort((left, right) => {
      const leftRank = sidebarChatProviderRank(left);
      const rightRank = sidebarChatProviderRank(right);
      if (leftRank.group !== rightRank.group) return leftRank.group - rightRank.group;
      const providerDiff = leftRank.provider.localeCompare(rightRank.provider, undefined, { sensitivity: "base" });
      if (providerDiff !== 0) return providerDiff;
      return compareDisplayName(left, right);
    });
  }
  const activity = options.activityById;
  const recent = [...items].sort((left, right) => (activity?.get(right.id) ?? 0) - (activity?.get(left.id) ?? 0));
  if (order === "recent") return recent;
  const unread = options.unreadIds;
  if (!unread || unread.size === 0) return recent;
  return [...recent.filter((item) => unread.has(item.id)), ...recent.filter((item) => !unread.has(item.id))];
}
