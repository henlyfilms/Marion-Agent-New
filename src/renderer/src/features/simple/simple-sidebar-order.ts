import {
  SIDEBAR_FOLDER_LEVELS,
  SIDEBAR_UNASSIGNED_SECTION_ID,
  type SidebarLayoutAction,
  type SidebarLayoutSnapshot,
  sidebarFolderAncestors,
  sidebarFolderHeight,
  sidebarFolderParents,
} from "@marion/contracts/ipc";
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
  return planSimpleSidebarRewrite(next, assigned);
}

function planSimpleSidebarRewrite(
  orderedIds: readonly string[],
  sectionOf: (agentId: string) => string | null,
): SidebarLayoutAction[] {
  const bySection = new Map<string | null, string[]>();
  for (const agentId of orderedIds) {
    const sectionId = sectionOf(agentId);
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

export function planSimpleSidebarRestore(
  previous: SidebarLayoutSnapshot,
  actions: readonly SidebarLayoutAction[],
): SidebarLayoutAction[] {
  const moved = new Set(actions.flatMap((action) => (action.type === "move-agent" ? [action.agentId] : [])));
  if (moved.size === 0) return [];
  const rank = new Map(previous.agentOrder.map((agentId, index) => [agentId, index]));
  const ordered = [...moved].sort(
    (left, right) => (rank.get(left) ?? Number.MAX_SAFE_INTEGER) - (rank.get(right) ?? Number.MAX_SAFE_INTEGER),
  );
  return planSimpleSidebarRewrite(ordered, layoutSectionOf(previous));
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

interface SimpleSidebarFolderNode<T, C = never> {
  id: string;
  custom: boolean;
  name: string;
  depth: number;
  parentId: string | null;
  agents: T[];
  channels: C[];
  childIds: string[];
}

export interface SimpleSidebarFolderTree<T, C = never> {
  rootIds: string[];
  nodes: ReadonlyMap<string, SimpleSidebarFolderNode<T, C>>;
  parents: ReadonlyMap<string, string>;
  headed: boolean;
}

function groupBySection<T extends { id: string }>(
  items: readonly T[],
  custom: ReadonlyMap<string, unknown>,
  sectionOf: (chatId: string) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const resolved = sectionOf(item.id);
    const sectionId = custom.has(resolved) ? resolved : SIDEBAR_UNASSIGNED_SECTION_ID;
    const group = groups.get(sectionId);
    if (group) group.push(item);
    else groups.set(sectionId, [item]);
  }
  return groups;
}

export function buildSimpleSidebarFolders<T extends { id: string }, C extends { id: string } = never>(
  listed: readonly T[],
  layout: SidebarLayoutSnapshot,
  sectionOf: (chatId: string) => string = sidebarSectionResolver(layout),
  channels: readonly C[] = [],
): SimpleSidebarFolderTree<T, C> {
  const custom = new Map(layout.sections.map((section) => [section.id, section]));
  const agentsBySection = groupBySection(listed, custom, sectionOf);
  const channelsBySection = groupBySection(channels, custom, sectionOf);
  const parents = sidebarFolderParents(layout);
  const hasUnassigned =
    (agentsBySection.get(SIDEBAR_UNASSIGNED_SECTION_ID)?.length ?? 0) > 0 ||
    (channelsBySection.get(SIDEBAR_UNASSIGNED_SECTION_ID)?.length ?? 0) > 0;
  const visible = layout.order.filter(
    (sectionId) => custom.has(sectionId) || (sectionId === SIDEBAR_UNASSIGNED_SECTION_ID && hasUnassigned),
  );
  if (hasUnassigned && !visible.includes(SIDEBAR_UNASSIGNED_SECTION_ID)) visible.push(SIDEBAR_UNASSIGNED_SECTION_ID);
  const nodes = new Map<string, SimpleSidebarFolderNode<T, C>>();
  const rootIds: string[] = [];
  for (const sectionId of visible) {
    const parentId = parents.get(sectionId) ?? null;
    nodes.set(sectionId, {
      id: sectionId,
      custom: custom.has(sectionId),
      name: custom.get(sectionId)?.name ?? "",
      depth: sidebarFolderAncestors(parents, sectionId).length,
      parentId,
      agents: agentsBySection.get(sectionId) ?? [],
      channels: channelsBySection.get(sectionId) ?? [],
      childIds: [],
    });
  }
  for (const sectionId of visible) {
    const parentId = nodes.get(sectionId)?.parentId ?? null;
    const parent = parentId === null ? undefined : nodes.get(parentId);
    if (parent) parent.childIds.push(sectionId);
    else rootIds.push(sectionId);
  }
  return { rootIds, nodes, parents, headed: layout.sections.length > 0 };
}

function simpleFolderChildren<T, C>(tree: SimpleSidebarFolderTree<T, C>, parentId: string | null): string[] {
  return parentId === null ? tree.rootIds : (tree.nodes.get(parentId)?.childIds ?? []);
}

export function simpleFolderAgents<T, C>(
  tree: SimpleSidebarFolderTree<T, C>,
  open: (sectionId: string) => boolean = () => true,
): T[] {
  const visit = (sectionId: string): T[] => {
    const node = tree.nodes.get(sectionId);
    if (!node || !open(sectionId)) return [];
    return [...node.agents, ...node.childIds.flatMap(visit)];
  };
  return tree.rootIds.flatMap(visit);
}

export function simpleFolderAgentsDeep<T, C>(tree: SimpleSidebarFolderTree<T, C>, sectionId: string): T[] {
  const node = tree.nodes.get(sectionId);
  if (!node) return [];
  return [...node.agents, ...node.childIds.flatMap((childId) => simpleFolderAgentsDeep(tree, childId))];
}

export function simpleFolderChannelsDeep<T, C>(tree: SimpleSidebarFolderTree<T, C>, sectionId: string): C[] {
  const node = tree.nodes.get(sectionId);
  if (!node) return [];
  return [...node.channels, ...node.childIds.flatMap((childId) => simpleFolderChannelsDeep(tree, childId))];
}

export function simpleFolderChatCount<T, C>(tree: SimpleSidebarFolderTree<T, C>, sectionId: string): number {
  const node = tree.nodes.get(sectionId);
  if (!node) return 0;
  return (
    node.agents.length +
    node.channels.length +
    node.childIds.reduce((total, childId) => total + simpleFolderChatCount(tree, childId), 0)
  );
}

export function simpleFolderLabel<T, C>(tree: SimpleSidebarFolderTree<T, C>, sectionId: string): string {
  return [...sidebarFolderAncestors(tree.parents, sectionId), sectionId]
    .map((id) => tree.nodes.get(id)?.name ?? "")
    .filter(Boolean)
    .join(" / ");
}

export function simpleFolderCanNest<T, C>(
  tree: SimpleSidebarFolderTree<T, C>,
  sectionId: string,
  parentId: string | null,
): boolean {
  if (!tree.nodes.get(sectionId)?.custom) return parentId === null;
  if (parentId === null) return true;
  const parent = tree.nodes.get(parentId);
  if (!parent?.custom) return false;
  if (parentId === sectionId || sidebarFolderAncestors(tree.parents, parentId).includes(sectionId)) return false;
  return parent.depth + 1 + sidebarFolderHeight(tree.parents, sectionId) < SIDEBAR_FOLDER_LEVELS;
}

export function simpleFolderDestinations<T, C>(tree: SimpleSidebarFolderTree<T, C>, sectionId: string): string[] {
  const parentId = tree.nodes.get(sectionId)?.parentId ?? null;
  return [...tree.nodes.values()]
    .filter((node) => node.custom && node.id !== parentId && simpleFolderCanNest(tree, sectionId, node.id))
    .map((node) => node.id);
}

export function simpleFolderSiblingIndex<T, C>(
  tree: SimpleSidebarFolderTree<T, C>,
  sectionId: string,
): { index: number; total: number } {
  const siblings = simpleFolderChildren(tree, tree.nodes.get(sectionId)?.parentId ?? null);
  return { index: siblings.indexOf(sectionId), total: siblings.length };
}

export function planSimpleFolderMove<T, C>(
  tree: SimpleSidebarFolderTree<T, C>,
  sectionId: string,
  direction: "up" | "down",
): SidebarLayoutAction | null {
  const parentId = tree.nodes.get(sectionId)?.parentId ?? null;
  const siblings = simpleFolderChildren(tree, parentId);
  const index = siblings.indexOf(sectionId);
  if (index < 0) return null;
  if (direction === "up") {
    const before = siblings[index - 1];
    return before ? { type: "nest", sectionId, parentId, beforeSectionId: before } : null;
  }
  if (index + 1 >= siblings.length) return null;
  return { type: "nest", sectionId, parentId, beforeSectionId: siblings[index + 2] ?? null };
}

export function planSimpleFolderNest<T, C>(
  tree: SimpleSidebarFolderTree<T, C>,
  sectionId: string,
  parentId: string | null,
): SidebarLayoutAction | null {
  if ((tree.nodes.get(sectionId)?.parentId ?? null) === parentId) return null;
  if (!simpleFolderCanNest(tree, sectionId, parentId)) return null;
  return { type: "nest", sectionId, parentId, beforeSectionId: null };
}
