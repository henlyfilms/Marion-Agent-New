import { AppLogo } from "@marion/brand";
import {
  type ChannelSummary,
  type OwnerProfile,
  resolveAgentRoleMode,
  SIDEBAR_FOLDER_LEVELS,
  SIDEBAR_UNASSIGNED_SECTION_ID,
  type SidebarLayoutAction,
} from "@marion/contracts/ipc";
import {
  ArrowDownWideNarrow,
  Bell,
  BellOff,
  Button,
  buttonVariants,
  Check,
  CheckCheck,
  ChevronRight,
  CircleDot,
  ConfirmDialog,
  ContextMenu,
  DropdownMenu,
  Flame,
  Gauge,
  LabelTooltip,
  LabelTooltipTrigger,
  Layers,
  ListChecks,
  Maximize2,
  Moon,
  MotionTooltip,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  SquareTerminal,
} from "@marion/ui";
import type { AgentProfile } from "@marion/ui/data";
import { AgentAvatar } from "@marion/ui/features/agents/AgentAvatar";
import { AGENT_ROLE_LABEL, AgentRoleBadge } from "@marion/ui/features/agents/AgentRoleBadge";
import { PrivateChatBadge } from "@marion/ui/features/agents/PrivateChatBadge";
import { ChannelAvatar } from "@marion/ui/features/channels/ChannelAvatar";
import { createSidebarActivity, sidebarAgentActivitySource } from "@marion/ui/features/sidebar/sidebar-activity";
import { sidebarSectionResolver, sortByLayoutOrder } from "@marion/ui/features/sidebar/sidebar-agent-order";
import { sidebarMessageTime } from "@marion/ui/features/sidebar/sidebar-filtering";
import { withoutUnpinnedExecutive } from "@marion/ui/features/sidebar/sidebar-pins";
import { stripMarkdownPreview } from "@marion/ui/features/sidebar/sidebar-preview-text";
import { createSidebarSelectionGlide } from "@marion/ui/features/sidebar/sidebar-selection-glide";
import {
  SIDEBAR_CHAT_ORDER_LABEL,
  SIDEBAR_CHAT_ORDERS,
  SIDEBAR_HIDDEN_GROUP_OPEN_ID,
  type SidebarAgentState,
  sidebarChatOrderSortsSections,
} from "@marion/ui/features/sidebar/sidebar-types";
import { createSidebarPendingStore } from "@marion/ui/features/sidebar/stores/pending-store";
import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { useLayout } from "../../layout";
import { useNavigation } from "../../navigation";
import { useTurns } from "../../turns";
import { swapView } from "../../view-swap";
import { useAgentTasks } from "../agent-tasks/agent-tasks-context";
import { useAgentActions } from "../agents/agent-actions";
import { createAgentActivity } from "../agents/agent-activity";
import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import { useConversation } from "../conversation/conversation-context";
import { useMarionCode } from "../marion-code/marion-code-context";
import { RunsOnMenu } from "../servers/bot-move";
import { OtherComputerBots, SelectedComputer } from "../servers/OtherComputerBots";
import { useServers } from "../servers/servers-context";
import { useSidebar } from "../sidebar/sidebar-context";
import { collectWaitingOnYou, formatWaitingBadgeCount } from "../tasks/waiting-on-you";
import { useWhatsNew } from "../updates/whats-new-context";
import { RailChangelogButton } from "../window/RailChangelogButton";
import { ThemeToggleButton } from "../window/ThemeToggleButton";
import { useWindowPage } from "../window/window-page-context";
import { SimpleChannelItem, SimpleMoveToMenu } from "./SimpleChatMenus";
import { SimpleCreateMenu } from "./SimpleCreateMenu";
import { type SimpleFolderController, SimpleFolderDraft, SimpleFolderSection } from "./SimpleSidebarFolders";
import { createDockCrossfade } from "./simple-motion";
import { createSimpleInsertMotion } from "./simple-sidebar-insert";
import {
  applySimpleSidebarMove,
  buildSimpleSidebarFolders,
  groupSimpleSidebarAgents,
  planSimpleFolderMove,
  planSimpleFolderNest,
  planSimpleSidebarReorder,
  planSimpleSidebarRestore,
  reorderSimplePinnedItems,
  type SimpleSidebarMove,
  simpleFolderAgents,
  simpleFolderLabel,
} from "./simple-sidebar-order";
import { createSimpleReorder, reorderItemRects, slideReorderItems } from "./simple-sidebar-reorder";

const SECTION_SLIDE_MS = 420;
const SECTION_SLIDE_WAIT_MS = 1500;
const SIMPLE_SELECTED_ROW = ":is(.simple-bot-row, .simple-pinned-tile).is-selected";

function accountInitials(account: OwnerProfile): string {
  const source = (account.name || "M").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "M";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

function keyboardMove(event: KeyboardEvent, ids: readonly string[], id: string): SimpleSidebarMove | null {
  if (!event.altKey || event.metaKey || event.ctrlKey) return null;
  const backward = event.key === "ArrowUp" || event.key === "ArrowLeft";
  const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
  if (!backward && !forward) return null;
  const index = ids.indexOf(id);
  const targetId = ids[backward ? index - 1 : index + 1];
  if (index < 0 || targetId === undefined) return null;
  return { id, targetId, after: forward };
}

export interface SimpleSidebarProps {
  inert?: boolean;
  account: () => OwnerProfile;
  collapsed: () => boolean;
  onToggleCollapse: () => void;
  onOpenChat: () => void;
  onOpenPage: () => void;
}

function SimpleRestoreGroup(props: {
  id: string;
  title: string;
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: JSX.Element;
}) {
  const { t } = useText();
  return (
    <section class="simple-folder simple-hidden-folder" aria-label={props.label}>
      <div class="simple-folder-head-slot">
        <div class="simple-folder-head simple-collapse-fade">
          <Button
            type="button"
            variant="ghost"
            class="simple-folder-header"
            aria-expanded={props.open ? "true" : "false"}
            aria-controls={props.id}
            onClick={() => props.onToggle()}
          >
            <ChevronRight class="simple-folder-chevron" aria-hidden="true" />
            <span class="simple-folder-name">{props.title}</span>
            <span class="simple-folder-count" aria-hidden="true">
              {t("sidebar.hidden.count", { count: props.count })}
            </span>
          </Button>
        </div>
      </div>
      <div
        class="simple-folder-collapse"
        data-collapsed={props.open ? undefined : ""}
        aria-hidden={props.open ? undefined : "true"}
        inert={!props.open}
      >
        <div id={props.id} class="simple-folder-body">
          {props.children}
        </div>
      </div>
    </section>
  );
}

export function SimpleSidebar(props: SimpleSidebarProps) {
  const { t, format } = useText();
  const layout = useLayout();
  const whatsNew = useWhatsNew();
  const windowPage = useWindowPage();
  const marionCode = useMarionCode();
  const channels = useChannels();
  const { agentList, activeAgent, openAgentSetup, userHiddenAgents, userPausedAgentIds, mutedAgentIds } = useAgents();
  const { editAgent, setAgentHiddenByUser, setAgentMuted } = useAgentActions();
  const { activeServer } = useServers();
  const { unreadReplies, conversations, markAgentChatRead, markAgentChatUnread } = useConversation();
  const { selectAgent, setGlobalSearchVisibility } = useNavigation();
  const {
    pinnedSidebarItems,
    pinSidebarItem,
    unpinSidebarItem,
    reorderPinnedSidebarItems,
    sidebarLayout,
    setSidebarLayout,
    loadLayout,
    applySidebarLayoutAction,
    collapsedSidebarSectionIds,
    toggleSidebarSection,
  } = useSidebar();
  const { agentStates, agentMoods } = createAgentActivity();
  const agentTasks = useAgentTasks();
  const navActive = (): "tasks" | "sessions" | "code" | null => {
    if (marionCode.open()) return "code";
    const page = windowPage.page();
    if (page === "tasks" || page === "sessions") return page;
    return null;
  };
  const [sortOpen, setSortOpen] = createSignal(false);
  const togglePage = (page: "tasks" | "sessions" | "usage" | "stats", event: MouseEvent) => {
    if (windowPage.page() === page) {
      windowPage.showAgents();
      return;
    }
    const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    if (page === "tasks") windowPage.openTasks(target);
    else if (page === "sessions") windowPage.openSessions(target);
    else if (page === "usage") windowPage.openUsage(target);
    else windowPage.openStats(target);
    props.onOpenPage();
  };
  const { approvals, pendingPrompts } = useTurns();
  const hideAllowed = () => activeServer() !== undefined;
  const [pendingMove, setPendingMove] = createSignal<{
    order: readonly string[];
    agentId: string;
    sectionId: string | null;
  } | null>(null);
  let scrollElement: HTMLDivElement | undefined;
  let moveToken = 0;
  let persistQueue: Promise<unknown> = Promise.resolve();

  const listReorder = createSimpleReorder({
    disabled: () => false,
    scroller: () => scrollElement,
    onMove: (move) => moveListedAgent(move),
  });
  const pinnedReorder = createSimpleReorder({
    disabled: () => false,
    scroller: () => scrollElement,
    onMove: (move) => movePinnedAgent(move),
  });
  const dragActive = () => listReorder.dragging() || pinnedReorder.dragging();

  const pinnedAgentIds = createMemo(
    () => new Set(pinnedSidebarItems().flatMap((item) => (item.kind === "agent" ? [item.id] : []))),
  );
  const executiveAgentId = createMemo(() => agentList().find((agent) => agent.executive === true)?.id ?? null);

  const currentOrder = () => layout.sidebarChatOrder();

  const userHiddenIds = createMemo(() => new Set(userHiddenAgents().map((item) => item.agentId)));
  const agentWaits = (agentId: string) => agentStates()[agentId]?.kind === "waiting";
  const hiddenAgentList = createMemo(() =>
    sortByLayoutOrder(
      agentList().filter((agent) => userHiddenIds().has(agent.id) && !agentWaits(agent.id)),
      sidebarLayout().agentOrder,
    ),
  );
  const activityById = createSidebarActivity({
    enabled: () => currentOrder() !== "manual",
    sources: () => agentList().map(sidebarAgentActivitySource),
    dragActive,
  });
  let heldUnreadIds: ReadonlySet<string> = new Set();
  const unreadIds = createMemo(() => {
    const next = new Set(
      Object.entries(unreadReplies())
        .filter(([, count]) => count > 0)
        .map(([id]) => id),
    );
    if (!dragActive()) heldUnreadIds = next;
    return heldUnreadIds;
  });

  const groups = createMemo(() => {
    const list = agentList().filter((agent) => !userHiddenIds().has(agent.id) || agentWaits(agent.id));
    const grouped = groupSimpleSidebarAgents(list, currentOrder(), {
      pinnedItems: pinnedSidebarItems(),
      layout: sidebarLayout(),
      unreadIds: unreadIds(),
      activityById: activityById(),
    });
    const pending = pendingMove()?.order;
    if (!pending) return grouped;
    const rank = new Map(pending.map((id, index) => [id, index]));
    const position = (agent: AgentProfile) => rank.get(agent.id) ?? pending.length;
    return { ...grouped, listed: [...grouped.listed].sort((left, right) => position(left) - position(right)) };
  });
  const pinnedAgents = () => groups().pinned;
  const listedAgents = () => groups().listed;
  const hasAgents = () => pinnedAgents().length > 0 || listedAgents().length > 0;

  const visibleChannels = createMemo(() => channels.state.channels.filter((channel) => !channel.archived));
  const deletedChannels = createMemo(() => channels.state.channels.filter((channel) => channel.archived));
  const pinnedChannels = createMemo(() =>
    pinnedSidebarItems().flatMap((item) =>
      item.kind === "channel" ? visibleChannels().filter((channel) => channel.id === item.id) : [],
    ),
  );
  const listedChannels = createMemo(() => {
    const pinnedIds = new Set(pinnedChannels().map((channel) => channel.id));
    return visibleChannels().filter((channel) => !pinnedIds.has(channel.id));
  });
  const insertMotion = createSimpleInsertMotion(() => channels.state.listed);

  const layoutSectionOf = (agentId: string): string | null => {
    const sectionId = sidebarSectionResolver(sidebarLayout())(agentId);
    return sectionId === SIDEBAR_UNASSIGNED_SECTION_ID ? null : sectionId;
  };

  const folderTree = createMemo(() => {
    const snapshot = sidebarLayout();
    const resolve = sidebarSectionResolver(snapshot);
    const pending = pendingMove();
    const sectionOf = pending
      ? (agentId: string) =>
          agentId === pending.agentId ? (pending.sectionId ?? SIDEBAR_UNASSIGNED_SECTION_ID) : resolve(agentId)
      : resolve;
    return buildSimpleSidebarFolders(listedAgents(), snapshot, sectionOf, listedChannels());
  });
  const collapsedFolderIds = createMemo(() => new Set(collapsedSidebarSectionIds()));
  const folderOpen = (sectionId: string) =>
    props.collapsed() || !folderTree().headed || !collapsedFolderIds().has(sectionId);
  const orderedListedIds = () => simpleFolderAgents(folderTree()).map((agent) => agent.id);
  const visibleListedIds = () => simpleFolderAgents(folderTree(), folderOpen).map((agent) => agent.id);
  const folderChoices = () =>
    [...folderTree().nodes.values()].flatMap((node) =>
      node.custom ? [{ id: node.id, label: simpleFolderLabel(folderTree(), node.id) }] : [],
    );
  const channelOrder = () => [
    ...pinnedChannels().map((channel) => channel.id),
    ...[...folderTree().nodes.values()].flatMap((node) => [node.id, ...node.channels.map((channel) => channel.id)]),
  ];

  const refreshLayout = () =>
    loadLayout()
      .then((value) => {
        if (value) setSidebarLayout((current) => (value.revision >= current.revision ? value : current));
      })
      .catch(() => undefined);

  const persistLayout = (actions: readonly SidebarLayoutAction[], restore = false): Promise<boolean> => {
    const persist = async () => {
      const before = sidebarLayout();
      let applied = 0;
      try {
        for (const action of actions) {
          await applySidebarLayoutAction(action);
          applied += 1;
        }
        return true;
      } catch {
        const rollback = restore && applied > 0 ? planSimpleSidebarRestore(before, actions.slice(0, applied)) : [];
        for (const action of rollback) {
          const restored = await applySidebarLayoutAction(action).then(
            () => true,
            () => false,
          );
          if (!restored) break;
        }
        await refreshLayout();
        actionToast.error(t("sidebar.announce.updateFailed"));
        return false;
      }
    };
    const run = persistQueue.then(persist, persist);
    persistQueue = run;
    return run;
  };

  const startPendingMove = (pending: { order: readonly string[]; agentId: string; sectionId: string | null }) => {
    moveToken += 1;
    const token = moveToken;
    setPendingMove(pending);
    return () => {
      if (token === moveToken) setPendingMove(null);
    };
  };

  const moveListedAgent = (move: SimpleSidebarMove) => {
    const ids = orderedListedIds();
    if (!ids.includes(move.id) || !ids.includes(move.targetId)) return;
    const order = currentOrder();
    const targetSection = layoutSectionOf(move.targetId);
    if (sidebarChatOrderSortsSections(order) && layoutSectionOf(move.id) !== targetSection) {
      const finish = startPendingMove({ order: ids, agentId: move.id, sectionId: targetSection });
      void persistLayout([
        { type: "move-agent", agentId: move.id, sectionId: targetSection, beforeAgentId: null },
      ]).then(finish);
      return;
    }
    const rewriteAll = order !== "manual";
    const actions = planSimpleSidebarReorder(ids, move, sidebarLayout(), rewriteAll);
    if (actions.length === 0) return;
    const finish = startPendingMove({
      order: applySimpleSidebarMove(ids, move),
      agentId: move.id,
      sectionId: targetSection,
    });
    void persistLayout(actions, rewriteAll).then((saved) => {
      if (saved && rewriteAll && currentOrder() === order) layout.setSidebarChatOrder("manual");
      finish();
    });
  };

  const assignChatFolder = (chatId: string, sectionId: string | null) => {
    if (layoutSectionOf(chatId) === sectionId) return;
    slideAfter(() => void persistLayout([{ type: "assign", agentId: chatId, sectionId }]));
  };

  const movePinnedAgent = (move: SimpleSidebarMove) => {
    const saved = pinnedSidebarItems();
    const next = reorderSimplePinnedItems(
      saved,
      executiveAgentId(),
      pinnedAgents().map((agent) => agent.id),
      move,
    );
    reorderPinnedSidebarItems(withoutUnpinnedExecutive(next, saved, executiveAgentId()));
  };

  const customSectionById = createMemo(() => new Map(sidebarLayout().sections.map((section) => [section.id, section])));
  const folderEditor = createSidebarPendingStore({
    customSectionById,
    props: {
      get agents() {
        return agentList();
      },
      get channels() {
        return visibleChannels();
      },
      get layout() {
        return sidebarLayout();
      },
      onExpand: () => {
        if (props.collapsed()) props.onToggleCollapse();
      },
      onMutateLayout: async (action) => {
        await applySidebarLayoutAction(action);
      },
      onDeleteChannel: channels.remove,
    },
  });

  const tasksWaitingCount = createMemo(() => {
    const agents = agentList();
    const tasks = agents.flatMap((agent) => agentTasks.snapshot(agent.id)?.tasks ?? []);
    return collectWaitingOnYou({
      approvals: approvals(),
      pendingPrompts: pendingPrompts(),
      agents,
      tasks,
    }).length;
  });

  const hasNewTaskAnswers = createMemo(() => {
    const totals = agentTasks.unreadTotals();
    return agentList().some((agent) => !userPausedAgentIds().has(agent.id) && (totals[agent.id] ?? 0) > 0);
  });

  const activeAgentId = () => (channels.state.selectedId ? "" : (activeAgent()?.id ?? ""));

  let pendingSlide: { before: Map<string, DOMRect>; until: number } | undefined;
  const slideAfter = (change: () => void) => {
    if (scrollElement)
      pendingSlide = { before: reorderItemRects(scrollElement), until: performance.now() + SECTION_SLIDE_WAIT_MS };
    change();
  };

  let navElement: HTMLElement | undefined;
  let footerElement: HTMLElement | undefined;
  createDockCrossfade({ layout: props.collapsed, nav: () => navElement, footer: () => footerElement });

  const selectionKey = () => {
    if (windowPage.page() !== "agents") return "";
    const channelId = channels.state.selectedId;
    return channelId ? `channel:${channelId}` : activeAgentId();
  };
  createSidebarSelectionGlide(() => scrollElement, selectionKey, {
    activeSelector: SIMPLE_SELECTED_ROW,
    rowOf: (container, key) =>
      key
        ? container.querySelector<HTMLElement>(
            `[data-reorder-id="${CSS.escape(key)}"] :is(.simple-bot-row, .simple-pinned-tile)`,
          )
        : null,
  });
  createEffect(
    () => ({
      order: `${pinnedAgents().map((agent) => agent.id)}|${visibleListedIds()}|${channelOrder()}`,
      collapsed: props.collapsed(),
      dragging: dragActive(),
      before: scrollElement ? reorderItemRects(scrollElement) : undefined,
    }),
    (next, previous) => {
      if (!scrollElement || !previous || next.order === previous.order) return;
      const asked = pendingSlide && performance.now() <= pendingSlide.until ? pendingSlide.before : undefined;
      pendingSlide = undefined;
      if (asked) slideReorderItems(scrollElement, asked, SECTION_SLIDE_MS);
      else if (next.before && next.collapsed === previous.collapsed && !next.dragging)
        slideReorderItems(scrollElement, next.before, SECTION_SLIDE_MS);
    },
  );

  const openAgent = (agentId: string) => {
    swapView(() => {
      channels.close();
      windowPage.showAgents();
      void selectAgent(agentId);
      props.onOpenChat();
    });
  };

  const openAgentSettings = (agentId: string) => {
    swapView(() => {
      channels.close();
      windowPage.showAgents();
      editAgent(agentId);
      props.onOpenChat();
    });
  };

  const openChannel = (channelId: string) => {
    swapView(() => {
      windowPage.showAgents();
      void channels.open(channelId);
      props.onOpenChat();
    });
  };

  const openChannelSettings = (channelId: string) => {
    swapView(() => {
      windowPage.showAgents();
      void channels.editChannel(channelId);
      props.onOpenChat();
    });
  };

  const openNewChannel = () => {
    windowPage.showAgents();
    channels.create();
  };

  const openNewBot = () => {
    swapView(() => {
      channels.close();
      windowPage.showAgents();
      openAgentSetup();
      props.onOpenChat();
    });
  };

  const previewText = (agent: AgentProfile, state: SidebarAgentState | undefined): string => {
    if (state?.kind === "waiting") return t("app.simple.waiting");
    if (state?.kind === "working") return t("app.simple.working");
    const messages = conversations[agent.id]?.messages;
    if (messages && messages.length > 0) {
      const last = messages[messages.length - 1];
      const text = last?.body ? stripMarkdownPreview(last.body) : "";
      if (text) return text;
      const workRunTitle = last?.actionMarker?.kind === "work-run" ? last.actionMarker.run.title.trim() : undefined;
      if (workRunTitle) return workRunTitle;
      const attachmentName = last?.attachments?.[0]?.name?.trim();
      if (attachmentName) return attachmentName;
    }
    return agent.preview || t("app.simple.noMessages");
  };

  const activityTime = (agent: AgentProfile) => (agent.updatedAt ? sidebarMessageTime(agent.updatedAt, format) : "");

  const collapseLabel = () => (props.collapsed() ? t("app.simple.expandSidebar") : t("app.simple.collapseSidebar"));

  const agentUnread = (agent: AgentProfile) =>
    userPausedAgentIds().has(agent.id) ? 0 : (unreadReplies()[agent.id] ?? 0);

  const agentStatus = (agent: AgentProfile) => {
    const state = () => agentStates()[agent.id];
    const unread = () => agentUnread(agent);
    return {
      state,
      unread,
      selected: () => windowPage.page() === "agents" && activeAgentId() === agent.id,
      working: () => state()?.kind === "working",
      waiting: () => state()?.kind === "waiting",
    };
  };

  const agentRoleHint = (agent: AgentProfile) =>
    [agent.title.trim(), t(AGENT_ROLE_LABEL[resolveAgentRoleMode(agent)])].filter(Boolean).join(" · ");
  const agentRowLabel = (agent: AgentProfile) => {
    const unread = agentUnread(agent);
    return [
      agent.name,
      t(AGENT_ROLE_LABEL[resolveAgentRoleMode(agent)]),
      agent.privateChat ? t("agent.privateChat.badge") : "",
      unread > 0 ? t("sidebar.state.unread", { count: unread }) : "",
    ]
      .filter(Boolean)
      .join(". ");
  };
  const channelRowLabel = (channel: ChannelSummary) =>
    channel.unreadCount > 0
      ? `${channel.name}. ${t("sidebar.channel.unread", { count: channel.unreadCount })}`
      : channel.name;

  const agentAvatar = (agent: AgentProfile, status: ReturnType<typeof agentStatus>, extraClass?: string) => (
    <span class={["simple-bot-avatar", extraClass, { "is-working": status.working() }]}>
      <AgentAvatar agent={agent} mood={agentMoods()[agent.id] ?? "idle"} />
      <Show when={status.waiting()}>
        <span class="simple-status-dot is-attention" aria-hidden="true" />
      </Show>
      <Show when={!status.waiting() && !status.working() && status.unread() > 0}>
        <span class="simple-status-dot is-unread" aria-hidden="true" />
      </Show>
    </span>
  );

  const agentMenu = (agent: AgentProfile) => {
    const explicitPinned = () => pinnedAgentIds().has(agent.id);
    const muted = () => mutedAgentIds().has(agent.id);
    const hasUnread = () => (unreadReplies()[agent.id] ?? 0) > 0;
    return (
      <ContextMenu.Portal>
        <ContextMenu.Content class="agent-context-menu" aria-label={t("sidebar.agentMenu.label")}>
          <Show when={agent.executive !== true}>
            <ContextMenu.Item
              data-cuelume-tap="toggle"
              onSelect={() => {
                const ref = { kind: "agent" as const, id: agent.id };
                const pinned = explicitPinned();
                slideAfter(() => (pinned ? unpinSidebarItem(ref) : pinSidebarItem(ref)));
              }}
            >
              <Show when={explicitPinned()} fallback={<Pin class="agent-context-icon size-4" aria-hidden="true" />}>
                <PinOff class="agent-context-icon size-4" aria-hidden="true" />
              </Show>
              <span>{explicitPinned() ? t("sidebar.unpin") : t("sidebar.pin")}</span>
            </ContextMenu.Item>
          </Show>
          <Show
            when={hasUnread()}
            fallback={
              <ContextMenu.Item onSelect={() => void markAgentChatUnread(agent.id)}>
                <CircleDot class="agent-context-icon size-4" aria-hidden="true" />
                <span>{t("sidebar.agentMenu.markUnread")}</span>
              </ContextMenu.Item>
            }
          >
            <ContextMenu.Item onSelect={() => void markAgentChatRead(agent.id)}>
              <CheckCheck class="agent-context-icon size-4" aria-hidden="true" />
              <span>{t("sidebar.agentMenu.markRead")}</span>
            </ContextMenu.Item>
          </Show>
          <ContextMenu.Item data-cuelume-tap="toggle" onSelect={() => void setAgentMuted(agent.id, !muted())}>
            <Show when={muted()} fallback={<BellOff class="agent-context-icon size-4" aria-hidden="true" />}>
              <Bell class="agent-context-icon size-4" aria-hidden="true" />
            </Show>
            <span>{muted() ? t("sidebar.agentMenu.unmute") : t("sidebar.agentMenu.mute")}</span>
          </ContextMenu.Item>
          <SimpleMoveToMenu
            folders={folderChoices()}
            folderId={layoutSectionOf(agent.id)}
            onMove={(sectionId) => assignChatFolder(agent.id, sectionId)}
            onNewFolder={() => folderEditor.startCreateSection(agent.id)}
          />
          <RunsOnMenu bot={agent} />
          <ContextMenu.Item onSelect={() => openAgentSettings(agent.id)}>
            <Pencil class="agent-context-icon size-4" aria-hidden="true" />
            <span>{t("sidebar.agentMenu.edit")}</span>
          </ContextMenu.Item>
          <Show when={hideAllowed()}>
            <ContextMenu.Separator />
            <ContextMenu.Item onSelectAfterClose={() => void setAgentHiddenByUser(agent.id, true)}>
              <Moon class="agent-context-icon size-4" aria-hidden="true" />
              <span>{t("sidebar.agentMenu.hide")}</span>
            </ContextMenu.Item>
          </Show>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    );
  };

  const reorderItem = (
    agent: AgentProfile,
    ids: () => readonly string[],
    move: (move: SimpleSidebarMove) => void,
    tooltipDisabled: () => boolean,
    itemClass: string,
    children: JSX.Element,
  ) => (
    <LabelTooltip content={agent.name} placement="right" disabled={tooltipDisabled()}>
      <LabelTooltipTrigger
        as="div"
        class={itemClass}
        data-reorder-id={agent.id}
        onKeyDown={(event: KeyboardEvent) => {
          const next = keyboardMove(event, ids(), agent.id);
          if (!next) return;
          event.preventDefault();
          move(next);
        }}
      >
        {children}
      </LabelTooltipTrigger>
    </LabelTooltip>
  );

  const renderListedAgent = (agent: AgentProfile) => {
    const status = agentStatus(agent);
    return reorderItem(
      agent,
      visibleListedIds,
      moveListedAgent,
      () => !props.collapsed(),
      "simple-bot-item",
      <ContextMenu.Root modal={false}>
        <ContextMenu.Trigger
          as="button"
          type="button"
          class={[
            buttonVariants({ variant: "ghost" }),
            "simple-bot-row",
            { "is-selected": status.selected(), "is-working": status.working() },
          ]}
          aria-label={agentRowLabel(agent)}
          aria-current={status.selected() ? "page" : undefined}
          onClick={() => openAgent(agent.id)}
        >
          {agentAvatar(agent, status)}
          <span class="simple-bot-body simple-collapse-fade">
            <span class="simple-bot-text">
              <span class="simple-bot-title">
                <span class="simple-bot-heading">
                  <span class="simple-bot-name">{agent.name}</span>
                  <span class="simple-role-pill simple-bot-role" title={agentRoleHint(agent)}>
                    <AgentRoleBadge mode={resolveAgentRoleMode(agent)} decorative />
                    {agent.title.trim() || t(AGENT_ROLE_LABEL[resolveAgentRoleMode(agent)])}
                  </span>
                  <Show when={agent.privateChat}>
                    <PrivateChatBadge />
                  </Show>
                </span>
                <Show when={activityTime(agent)}>{(time) => <span class="simple-bot-time">{time()}</span>}</Show>
              </span>
              <span class="simple-bot-preview">{previewText(agent, status.state())}</span>
            </span>
            <Show when={status.waiting() || status.working() || status.unread() > 0}>
              <span class="simple-bot-meta">
                <Show when={status.waiting()}>
                  <span class="simple-bot-badge is-attention">{t("app.simple.waiting")}</span>
                </Show>
                <Show when={!status.waiting() && status.working()}>
                  <span class="simple-bot-spinner" aria-hidden="true" />
                </Show>
                <Show when={!status.waiting() && !status.working() && status.unread() > 0}>
                  <span class="simple-bot-unread cap-centered">{formatWaitingBadgeCount(status.unread())}</span>
                </Show>
              </span>
            </Show>
          </span>
        </ContextMenu.Trigger>
        {agentMenu(agent)}
      </ContextMenu.Root>,
    );
  };

  const channelSelected = (channel: ChannelSummary) =>
    windowPage.page() === "agents" && channels.state.selectedId === channel.id;

  const channelPicture = (channel: ChannelSummary, extraClass?: string) => (
    <span class={["simple-bot-avatar", extraClass]}>
      <ChannelAvatar
        members={channel.members}
        agents={agentList()}
        layout="cluster"
        icon={channel.icon}
        imageUrl={channel.imageUrl}
      />
      <Show when={!channel.archived && channel.unreadCount > 0}>
        <span class="simple-status-dot is-unread" aria-hidden="true" />
      </Show>
    </span>
  );

  const channelMenu = (channel: ChannelSummary, pinned: boolean) => ({
    pinned,
    deletable: channel.activeTasks === 0,
    folders: folderChoices(),
    folderId: layoutSectionOf(channel.id),
    onNewChannel: openNewChannel,
    onTogglePin: () => {
      const ref = { kind: "channel" as const, id: channel.id };
      slideAfter(() => (pinned ? unpinSidebarItem(ref) : pinSidebarItem(ref)));
    },
    onMove: (sectionId: string | null) => assignChatFolder(channel.id, sectionId),
    onNewFolder: () => folderEditor.startCreateSection(channel.id),
    onEdit: () => openChannelSettings(channel.id),
    onDelete: () => folderEditor.openDelete("channel", channel.id),
  });

  const renderChannel = (channel: ChannelSummary) => (
    <SimpleChannelItem
      channel={channel}
      class="simple-bot-item"
      collapsed={props.collapsed()}
      {...channelMenu(channel, false)}
    >
      <ContextMenu.Trigger
        as="button"
        type="button"
        class={[buttonVariants({ variant: "ghost" }), "simple-bot-row", { "is-selected": channelSelected(channel) }]}
        aria-label={channelRowLabel(channel)}
        aria-current={channelSelected(channel) ? "page" : undefined}
        onClick={() => openChannel(channel.id)}
      >
        {channelPicture(channel)}
        <span class="simple-bot-body simple-collapse-fade">
          <span class="simple-bot-text">
            <span class="simple-bot-name">{channel.name}</span>
            <span class="simple-bot-preview">
              {channel.lastMessage ? stripMarkdownPreview(channel.lastMessage.text) : t("app.simple.noMessages")}
            </span>
          </span>
          <Show when={channel.unreadCount > 0}>
            <span class="simple-bot-meta">
              <span class="simple-bot-unread cap-centered">{formatWaitingBadgeCount(channel.unreadCount)}</span>
            </span>
          </Show>
        </span>
      </ContextMenu.Trigger>
    </SimpleChannelItem>
  );

  const renderPinnedChannel = (channel: ChannelSummary) => (
    <SimpleChannelItem
      channel={channel}
      class="simple-pinned-item"
      collapsed={props.collapsed()}
      {...channelMenu(channel, true)}
    >
      <ContextMenu.Trigger
        as="button"
        type="button"
        class={[
          buttonVariants({ variant: "ghost" }),
          "simple-pinned-tile",
          { "is-selected": channelSelected(channel) },
        ]}
        aria-label={channelRowLabel(channel)}
        aria-current={channelSelected(channel) ? "page" : undefined}
        onClick={() => openChannel(channel.id)}
      >
        {channelPicture(channel, "simple-pinned-avatar")}
        <span class="simple-pinned-copy simple-collapse-fade">
          <span class="simple-pinned-name">{channel.name}</span>
        </span>
      </ContextMenu.Trigger>
    </SimpleChannelItem>
  );

  const hiddenFolderOpen = () => collapsedFolderIds().has(SIDEBAR_HIDDEN_GROUP_OPEN_ID);

  const renderHiddenAgent = (agent: AgentProfile) => {
    const status = agentStatus(agent);
    return (
      <div class="simple-bot-item simple-hidden-item">
        <Button
          type="button"
          variant="ghost"
          class={["simple-bot-row", { "is-selected": status.selected() }]}
          aria-label={agent.name}
          aria-current={status.selected() ? "page" : undefined}
          onClick={() => openAgent(agent.id)}
        >
          {agentAvatar(agent, status)}
          <span class="simple-bot-text">
            <span class="simple-bot-title">
              <span class="simple-bot-name">{agent.name}</span>
            </span>
            <span class="simple-bot-preview">{previewText(agent, status.state())}</span>
          </span>
        </Button>
        <Show when={hideAllowed()}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            class="simple-hidden-restore"
            aria-label={t("app.simple.restoreBot", { name: agent.name })}
            onClick={() => void setAgentHiddenByUser(agent.id, false)}
          >
            {t("sidebar.agentMenu.restore")}
          </Button>
        </Show>
      </div>
    );
  };

  const renderDeletedChannel = (channel: ChannelSummary) => (
    <div class="simple-bot-item simple-hidden-item">
      <Button
        type="button"
        variant="ghost"
        class={["simple-bot-row", { "is-selected": channelSelected(channel) }]}
        aria-label={channel.name}
        aria-current={channelSelected(channel) ? "page" : undefined}
        onClick={() => openChannel(channel.id)}
      >
        {channelPicture(channel)}
        <span class="simple-bot-text">
          <span class="simple-bot-title">
            <span class="simple-bot-name">{channel.name}</span>
          </span>
          <span class="simple-bot-preview">
            {channel.lastMessage ? stripMarkdownPreview(channel.lastMessage.text) : t("app.simple.noMessages")}
          </span>
        </span>
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        class="simple-hidden-restore"
        aria-label={t("app.simple.restoreBot", { name: channel.name })}
        onClick={() => void channels.restore(channel.id)}
      >
        {t("sidebar.agentMenu.restore")}
      </Button>
    </div>
  );

  const folders: SimpleFolderController = {
    tree: folderTree,
    railCollapsed: props.collapsed,
    folderCollapsed: (sectionId) => collapsedFolderIds().has(sectionId),
    toggle: toggleSidebarSection,
    unreadCount: (agents, folderChannels) =>
      agents.reduce((total, agent) => total + agentUnread(agent), 0) +
      folderChannels.reduce((total, channel) => total + channel.unreadCount, 0),
    canHoldFolder: (sectionId) => (folderTree().nodes.get(sectionId)?.depth ?? 0) + 1 < SIDEBAR_FOLDER_LEVELS,
    editor: folderEditor,
    startCreate: (agentId, parentId) => folderEditor.startCreateSection(agentId, parentId),
    move: (sectionId, direction) => {
      const action = planSimpleFolderMove(folderTree(), sectionId, direction);
      if (action) void persistLayout([action]);
    },
    nest: (sectionId, parentId) => {
      const action = planSimpleFolderNest(folderTree(), sectionId, parentId);
      if (action) void persistLayout([action]);
    },
    renderAgent: renderListedAgent,
    renderChannel,
  };

  return (
    <aside
      inert={props.inert}
      class={["simple-sidebar", { "is-collapsed": props.collapsed(), "has-marion-code": marionCode.available }]}
      aria-label={t("app.rail.agents")}
    >
      <div class="simple-sidebar-titlebar">
        <LabelTooltip content={collapseLabel()} placement="right">
          <LabelTooltipTrigger
            as={Button}
            type="button"
            variant="ghost"
            size="icon-sm"
            class="simple-sidebar-toggle"
            aria-label={collapseLabel()}
            aria-expanded={props.collapsed() ? "false" : "true"}
            onClick={props.onToggleCollapse}
          >
            <PanelLeft aria-hidden="true" />
          </LabelTooltipTrigger>
        </LabelTooltip>

        <div class="simple-sidebar-titlebar-fade simple-collapse-fade" inert={props.collapsed()}>
          <span class="simple-sidebar-brand-group">
            <AppLogo variant="production" class="simple-sidebar-logo" />
            <span class="simple-sidebar-brand">{t("app.simple.brand")}</span>
          </span>
          <div class="simple-sidebar-controls">
            <RailChangelogButton
              onOpenChangelog={whatsNew.reopen}
              size="icon-sm"
              triggerClass="simple-sidebar-icon-btn simple-sidebar-help-btn no-drag"
              tooltipPlacement="bottom"
            />
            <DropdownMenu.Root placement="bottom-end" gutter={4} onOpenChange={setSortOpen}>
              <MotionTooltip content={t("sidebar.order.title")} placement="bottom" suppressed={sortOpen()}>
                <DropdownMenu.Trigger
                  class={[buttonVariants({ variant: "ghost", size: "icon-sm" }), "simple-sidebar-icon-btn", "no-drag"]}
                  aria-label={t("sidebar.order.title")}
                >
                  <ArrowDownWideNarrow aria-hidden="true" />
                </DropdownMenu.Trigger>
              </MotionTooltip>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  class="ui-action-menu sidebar-filter-menu-content"
                  aria-label={t("sidebar.order.title")}
                >
                  <DropdownMenu.RadioGroup
                    value={currentOrder()}
                    onChange={(value: string) => {
                      const order = SIDEBAR_CHAT_ORDERS.find((candidate) => candidate === value);
                      if (order) slideAfter(() => layout.setSidebarChatOrder(order));
                    }}
                  >
                    <For each={SIDEBAR_CHAT_ORDERS}>
                      {(order) => (
                        <DropdownMenu.RadioItem value={order} closeOnSelect>
                          <span
                            class="ui-menu-check"
                            data-checked={currentOrder() === order ? "" : undefined}
                            aria-hidden="true"
                          >
                            <Show when={currentOrder() === order}>
                              <Check />
                            </Show>
                          </span>
                          <span>{t(SIDEBAR_CHAT_ORDER_LABEL[order])}</span>
                        </DropdownMenu.RadioItem>
                      )}
                    </For>
                  </DropdownMenu.RadioGroup>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
            <SimpleCreateMenu
              onNewBot={openNewBot}
              onNewChannel={openNewChannel}
              onNewFolder={() => folderEditor.startCreateSection()}
            />
          </div>
        </div>
      </div>

      <div class="simple-sidebar-search-slot" inert={props.collapsed()}>
        <div class="simple-sidebar-search-wrap simple-collapse-fade">
          <Button
            type="button"
            variant="ghost"
            class="simple-sidebar-search"
            aria-label={t("app.simple.searchChats")}
            onClick={() => setGlobalSearchVisibility(true)}
          >
            <Search class="simple-sidebar-search-icon" aria-hidden="true" />
            <span>{t("app.simple.search")}</span>
          </Button>
        </div>
      </div>

      <div class="simple-sidebar-list">
        <div class="simple-sidebar-scroll" ref={(element) => (scrollElement = element)}>
          <Show when={!props.collapsed()}>
            <SelectedComputer />
          </Show>
          <Show when={pinnedAgents().length + pinnedChannels().length > 0}>
            <section class="simple-pinned-group" aria-label={t("sidebar.pinned.label")}>
              <div
                class="simple-pinned-grid"
                ref={(element) => pinnedReorder.bind(element)}
                data-dragging={pinnedReorder.dragging() ? "" : undefined}
              >
                <For each={pinnedAgents()}>
                  {(agent) => {
                    const status = agentStatus(agent);
                    return reorderItem(
                      agent,
                      () => pinnedAgents().map((item) => item.id),
                      movePinnedAgent,
                      () => !props.collapsed(),
                      "simple-pinned-item",
                      <ContextMenu.Root modal={false}>
                        <ContextMenu.Trigger
                          as="button"
                          type="button"
                          class={[
                            buttonVariants({ variant: "ghost" }),
                            "simple-pinned-tile",
                            { "is-selected": status.selected(), "is-working": status.working() },
                          ]}
                          aria-label={agentRowLabel(agent)}
                          aria-current={status.selected() ? "page" : undefined}
                          onClick={() => openAgent(agent.id)}
                        >
                          {agentAvatar(agent, status, "simple-pinned-avatar")}
                          <span class="simple-pinned-copy simple-collapse-fade">
                            <span class="simple-pinned-name-line">
                              <span class="simple-pinned-name">{agent.name}</span>
                              <AgentRoleBadge mode={resolveAgentRoleMode(agent)} decorative hint />
                            </span>
                            <Show when={agent.title.trim()}>
                              {(role) => (
                                <span class="simple-role-pill simple-pinned-role" title={role()}>
                                  {role()}
                                </span>
                              )}
                            </Show>
                          </span>
                        </ContextMenu.Trigger>
                        {agentMenu(agent)}
                      </ContextMenu.Root>,
                    );
                  }}
                </For>
                <For each={pinnedChannels()}>{(channel) => renderPinnedChannel(channel)}</For>
              </div>
            </section>
          </Show>

          <div
            class="simple-bot-list"
            ref={(element) => {
              listReorder.bind(element);
              insertMotion.bind(element);
            }}
            data-dragging={listReorder.dragging() ? "" : undefined}
          >
            <For each={folderTree().rootIds}>
              {(sectionId) => <SimpleFolderSection controller={folders} sectionId={sectionId} />}
            </For>
            <SimpleFolderDraft controller={folders} parentId={null} />

            <Show when={!hasAgents()}>
              <Button
                type="button"
                variant="ghost"
                class="simple-bot-empty simple-collapse-fade"
                inert={props.collapsed()}
                onClick={openNewBot}
              >
                <Plus aria-hidden="true" />
                <span>{t("app.simple.emptyCreate")}</span>
              </Button>
            </Show>
          </div>

          <Show when={!props.collapsed() && hiddenAgentList().length > 0}>
            <SimpleRestoreGroup
              id="simple-hidden-agents-body"
              title={t("sidebar.hidden.title")}
              label={t("sidebar.hidden.label", { count: hiddenAgentList().length })}
              count={hiddenAgentList().length}
              open={hiddenFolderOpen()}
              onToggle={() => toggleSidebarSection(SIDEBAR_HIDDEN_GROUP_OPEN_ID)}
            >
              <For each={hiddenAgentList()}>{(agent) => renderHiddenAgent(agent)}</For>
            </SimpleRestoreGroup>
          </Show>
          <Show when={!props.collapsed() && deletedChannels().length > 0}>
            <SimpleRestoreGroup
              id="simple-deleted-channels-body"
              title={t("sidebar.deletedChannels.title")}
              label={t("sidebar.deletedChannels.label", { count: deletedChannels().length })}
              count={deletedChannels().length}
              open={channels.state.archived}
              onToggle={channels.toggleArchived}
            >
              <For each={deletedChannels()}>{(channel) => renderDeletedChannel(channel)}</For>
            </SimpleRestoreGroup>
          </Show>
          <Show when={!props.collapsed()}>
            <OtherComputerBots onOpen={props.onOpenChat} />
          </Show>
        </div>

        <nav
          ref={(element) => {
            navElement = element;
          }}
          class={["simple-sidebar-nav-row", { "is-rail": props.collapsed() }]}
          aria-label={t("app.simple.viewSwitch")}
          data-active={navActive() ?? "none"}
          style={{ "--simple-nav-count": String(marionCode.available ? 3 : 2) }}
        >
          <span class="simple-nav-glider" aria-hidden="true" />
          <LabelTooltip content={t("app.simple.tasks")} placement={props.collapsed() ? "right" : "top"}>
            <LabelTooltipTrigger
              as={Button}
              type="button"
              variant="ghost"
              size="sm"
              class={["simple-nav-pill-btn", { "is-active": navActive() === "tasks" }]}
              aria-label={hasNewTaskAnswers() ? t("app.simple.tasksNewAnswers") : t("app.simple.tasks")}
              aria-pressed={navActive() === "tasks" ? "true" : "false"}
              aria-current={windowPage.page() === "tasks" ? "page" : undefined}
              onClick={(event: MouseEvent) => togglePage("tasks", event)}
            >
              <ListChecks aria-hidden="true" />
              <span class="simple-nav-pill-label">{t("app.simple.tasks")}</span>
              <Show
                when={formatWaitingBadgeCount(tasksWaitingCount())}
                fallback={
                  <Show when={hasNewTaskAnswers()}>
                    <span class="simple-nav-new-dot" aria-hidden="true" />
                  </Show>
                }
              >
                {(badge) => <span class="simple-footer-badge cap-centered">{badge()}</span>}
              </Show>
            </LabelTooltipTrigger>
          </LabelTooltip>

          <LabelTooltip content={t("app.rail.sessions")} placement={props.collapsed() ? "right" : "top"}>
            <LabelTooltipTrigger
              as={Button}
              type="button"
              variant="ghost"
              size="sm"
              class={["simple-nav-pill-btn", { "is-active": navActive() === "sessions" }]}
              aria-label={t("app.rail.sessions")}
              aria-pressed={navActive() === "sessions" ? "true" : "false"}
              aria-current={windowPage.page() === "sessions" ? "page" : undefined}
              onClick={(event: MouseEvent) => togglePage("sessions", event)}
            >
              <Layers aria-hidden="true" />
              <span class="simple-nav-pill-label">{t("app.rail.sessions")}</span>
            </LabelTooltipTrigger>
          </LabelTooltip>

          <Show when={marionCode.available}>
            <LabelTooltip content={t("app.rail.switchToMarionCode")} placement={props.collapsed() ? "right" : "top"}>
              <LabelTooltipTrigger
                as={Button}
                type="button"
                variant="ghost"
                size="sm"
                class={["simple-nav-pill-btn", { "is-active": navActive() === "code" }]}
                aria-label={t("app.rail.marionCode")}
                aria-pressed={navActive() === "code" ? "true" : "false"}
                aria-current={navActive() === "code" ? "page" : undefined}
                onClick={() => marionCode.toggleMarionCode()}
              >
                <SquareTerminal aria-hidden="true" />
                <span class="simple-nav-pill-label">{t("app.simple.code")}</span>
              </LabelTooltipTrigger>
            </LabelTooltip>
          </Show>
        </nav>
      </div>

      <div
        ref={(element) => {
          footerElement = element;
        }}
        class={["simple-sidebar-footer", { "is-rail": props.collapsed() }]}
      >
        <LabelTooltip content={t("app.rail.settings")} placement={props.collapsed() ? "right" : "top"}>
          <LabelTooltipTrigger
            as={Button}
            type="button"
            variant="ghost"
            class={["simple-account-btn", { "is-active": windowPage.page() === "settings" }]}
            aria-current={windowPage.page() === "settings" ? "page" : undefined}
            aria-label={t("app.rail.settings")}
            onClick={(event: MouseEvent) => {
              const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
              windowPage.openSettings(target);
              props.onOpenPage();
            }}
          >
            <span class="simple-account-initials cap-centered">{accountInitials(props.account())}</span>
            <span class="simple-account-name">{props.account().name || t("app.simple.brand")}</span>
          </LabelTooltipTrigger>
        </LabelTooltip>

        <div class="simple-footer-actions">
          <ThemeToggleButton
            class="simple-footer-icon-btn"
            size="icon-sm"
            tooltipPlacement={props.collapsed() ? "right" : "top"}
            onOpenSettings={props.onOpenPage}
          />
          <LabelTooltip content={t("app.rail.usage")} placement={props.collapsed() ? "right" : "top"}>
            <LabelTooltipTrigger
              as={Button}
              type="button"
              variant="ghost"
              size="icon-sm"
              class={["simple-footer-icon-btn", { "is-active": windowPage.page() === "usage" }]}
              aria-label={t("app.rail.usage")}
              aria-current={windowPage.page() === "usage" ? "page" : undefined}
              onClick={(event: MouseEvent) => togglePage("usage", event)}
            >
              <Gauge aria-hidden="true" />
            </LabelTooltipTrigger>
          </LabelTooltip>

          <LabelTooltip content={t("app.rail.stats")} placement={props.collapsed() ? "right" : "top"}>
            <LabelTooltipTrigger
              as={Button}
              type="button"
              variant="ghost"
              size="icon-sm"
              class={["simple-footer-icon-btn", { "is-active": windowPage.page() === "stats" }]}
              aria-label={t("app.rail.stats")}
              aria-current={windowPage.page() === "stats" ? "page" : undefined}
              onClick={(event: MouseEvent) => togglePage("stats", event)}
            >
              <Flame aria-hidden="true" />
            </LabelTooltipTrigger>
          </LabelTooltip>

          <LabelTooltip content={t("app.rail.switchToAdvanced")} placement={props.collapsed() ? "right" : "top"}>
            <LabelTooltipTrigger
              as={Button}
              type="button"
              variant="ghost"
              size="icon-sm"
              class="simple-footer-icon-btn simple-mode-toggle-btn"
              aria-label={t("app.rail.switchToAdvanced")}
              onClick={layout.toggleUiMode}
            >
              <Maximize2 aria-hidden="true" />
            </LabelTooltipTrigger>
          </LabelTooltip>
        </div>
      </div>

      <Show when={folderEditor.channelDeleteTarget()}>
        {(channel) => (
          <ConfirmDialog
            open
            pending={folderEditor.deleting()}
            error={folderEditor.deleteError()}
            media={
              <ChannelAvatar
                members={channel().members}
                agents={agentList()}
                layout="cluster"
                icon={channel().icon}
                imageUrl={channel().imageUrl}
              />
            }
            title={t("sidebar.delete.title", { name: channel().name })}
            description={t("sidebar.delete.channelDescription")}
            confirmLabel={t("common.delete")}
            pendingLabel={t("sidebar.delete.pending")}
            onCancel={folderEditor.closeDelete}
            onConfirm={folderEditor.confirmDelete}
          />
        )}
      </Show>

      <Show when={folderEditor.sectionDeleteTarget()}>
        {(section) => (
          <ConfirmDialog
            open
            pending={folderEditor.deleting()}
            error={folderEditor.deleteError()}
            title={t("sidebar.delete.title", { name: section().name })}
            description={t("sidebar.delete.sectionDescription")}
            confirmLabel={t("common.delete")}
            pendingLabel={t("sidebar.delete.pending")}
            onCancel={folderEditor.closeDelete}
            onConfirm={folderEditor.confirmSectionDelete}
          />
        )}
      </Show>
    </aside>
  );
}
