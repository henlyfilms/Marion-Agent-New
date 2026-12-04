import type { SidebarLayoutAction, SidebarLayoutSnapshot } from "@marion/contracts/ipc";
import { SIDEBAR_UNASSIGNED_SECTION_ID } from "@marion/contracts/ipc";
import {
  sidebarAgentOrder,
  sidebarSectionResolver,
  sortSidebarChatItems,
} from "@marion/ui/features/sidebar/sidebar-agent-order";
import {
  type SidebarPinnedItem,
  sidebarPinnedItemKey,
  withExecutiveFirst,
} from "@marion/ui/features/sidebar/sidebar-pins";
import type { SidebarChatOrder } from "@marion/ui/features/sidebar/sidebar-types";

export interface SimpleSidebarAgentItem {
  id: string;
  name: string;
  provider?: string | null | undefined;
  executive?: boolean | undefined;
}

export interface SimpleSidebarGroupOptions {
  pinnedItems: readonly SidebarPinnedItem[];
  layout: SidebarLayoutSnapshot;
  unreadIds: ReadonlySet<string>;
  activityById: ReadonlyMap<string, number>;
}

export interface SimpleSidebarGroups<T> {
  pinned: T[];
  listed: T[];
}

export interface SimpleSidebarMove {
  id: string;
  targetId: string;
  after: boolean;
}

function sortSimpleGroup<T extends SimpleSidebarAgentItem>(
  group: readonly T[],
  order: SidebarChatOrder,
  options: Pick<SimpleSidebarGroupOptions, "unreadIds" | "activityById">,
): T[] {
  const effectiveOrder: SidebarChatOrder = order === "unread-group" ? "unread-first" : order;
  const items = group.map((agent) => ({
    kind: "agent" as const,
    id: agent.id,
    agent: { name: agent.name, provider: agent.provider ?? "" },
    source: agent,
  }));
  return sortSidebarChatItems(items, effectiveOrder, {
    activityById: options.activityById,
    unreadIds: options.unreadIds,
  }).map((item) => item.source);
}

export function groupSimpleSidebarAgents<T extends SimpleSidebarAgentItem>(
  agents: readonly T[],
  order: SidebarChatOrder,
  options: SimpleSidebarGroupOptions,
): SimpleSidebarGroups<T> {
  const manual = sidebarAgentOrder(agents, {
    layout: options.layout,
    pinnedItems: options.pinnedItems,
    hiddenAgentIds: new Set(),
  });
  const executiveId = agents.find((agent) => agent.executive === true)?.id ?? null;
  const pinnedIds = new Set(
    withExecutiveFirst(options.pinnedItems, executiveId).flatMap((item) => (item.kind === "agent" ? [item.id] : [])),
  );
  const pinned = manual.filter((agent) => pinnedIds.has(agent.id));
  const listed = manual.filter((agent) => !pinnedIds.has(agent.id));
  return { pinned, listed: order === "manual" ? listed : sortSimpleGroup(listed, order, options) };
}

export function applySimpleSidebarMove(ids: readonly string[], move: SimpleSidebarMove): string[] {
  if (move.id === move.targetId || !ids.includes(move.id) || !ids.includes(move.targetId)) return [...ids];
  const rest = ids.filter((id) => id !== move.id);
  const targetIndex = rest.indexOf(move.targetId);
  rest.splice(move.after ? targetIndex + 1 : targetIndex, 0, move.id);
  return rest;
}

function layoutSectionOf(layout: SidebarLayoutSnapshot): (agentId: string) => string | null {
  const resolve = sidebarSectionResolver(layout);
  return (agentId) => {
    const sectionId = resolve(agentId);
    return sectionId === SIDEBAR_UNASSIGNED_SECTION_ID ? null : sectionId;
  };
}

export function planSimpleSidebarReorder(
  visibleIds: readonly string[],
  move: SimpleSidebarMove,
  layout: SidebarLayoutSnapshot,
  rewriteAll: boolean,
): SidebarLayoutAction[] {
  const next = applySimpleSidebarMove(visibleIds, move);
  if (next.every((id, index) => id === visibleIds[index])) return [];
  const sectionOf = layoutSectionOf(layout);
  const targetSection = sectionOf(move.targetId);
  const assigned = (agentId: string) => (agentId === move.id ? targetSection : sectionOf(agentId));
  if (!rewriteAll) {
    const position = next.indexOf(move.id);
    const before = next.slice(position + 1).find((agentId) => assigned(agentId) === targetSection) ?? null;
    return [{ type: "move-agent", agentId: move.id, sectionId: targetSection, beforeAgentId: before }];
  }
  const bySection = new Map<string | null, string[]>();
  for (const agentId of next) {
    const sectionId = assigned(agentId);
    const group = bySection.get(sectionId);
    if (group) group.push(agentId);
    else bySection.set(sectionId, [agentId]);
  }
  const actions: SidebarLayoutAction[] = [];
  for (const [sectionId, group] of bySection) {
    for (let index = group.length - 1; index >= 0; index -= 1) {
      const agentId = group[index];
      if (agentId === undefined) continue;
      actions.push({ type: "move-agent", agentId, sectionId, beforeAgentId: group[index + 1] ?? null });
    }
  }
  return actions;
}

export function reorderSimplePinnedItems(
  savedItems: readonly SidebarPinnedItem[],
  executiveId: string | null,
  visibleIds: readonly string[],
  move: SimpleSidebarMove,
): SidebarPinnedItem[] {
  const shown = withExecutiveFirst(savedItems, executiveId);
  const visible = new Set(visibleIds);
  const nextAgents = applySimpleSidebarMove(visibleIds, move);
  let cursor = 0;
  const reordered = shown.map((item) => {
    if (item.kind !== "agent" || !visible.has(item.id)) return item;
    const id = nextAgents[cursor] ?? item.id;
    cursor += 1;
    return { kind: "agent" as const, id };
  });
  const seen = new Set<string>();
  return reordered.filter((item) => {
    const key = sidebarPinnedItemKey(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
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
