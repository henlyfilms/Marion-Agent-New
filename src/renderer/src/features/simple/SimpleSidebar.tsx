import { AppLogo } from "@marion/brand";
import type { OwnerProfile } from "@marion/contracts/ipc";
import {
  ArrowDownWideNarrow,
  Bell,
  BellOff,
  Button,
  buttonVariants,
  Check,
  CheckCheck,
  CircleDot,
  ContextMenu,
  DropdownMenu,
  Flame,
  Gauge,
  Hash,
  LabelTooltip,
  LabelTooltipTrigger,
  Layers,
  ListChecks,
  Maximize2,
  Moon,
  PanelLeft,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  Settings,
  Star,
} from "@marion/ui";
import { AgentAvatar } from "@marion/ui/features/agents/AgentAvatar";
import {
  SIDEBAR_CHAT_ORDER_LABEL,
  SIDEBAR_CHAT_ORDERS,
  type SidebarAgentState,
} from "@marion/ui/features/sidebar/sidebar-types";
import { useText } from "@marion/ui/text";
import { createMemo, For, Show } from "solid-js";
import { appPort } from "../../app-port";
import { useLayout } from "../../layout";
import { useNavigation } from "../../navigation";
import { useTurns } from "../../turns";
import { useAgentTasks } from "../agent-tasks/agent-tasks-context";
import { useAgentActions } from "../agents/agent-actions";
import { createAgentActivity } from "../agents/agent-activity";
import { useAgents } from "../agents/agents-context";
import { useChannels } from "../channels/channels-context";
import { useConversation } from "../conversation/conversation-context";
import { useServers } from "../servers/servers-context";
import { useSidebar } from "../sidebar/sidebar-context";
import { collectWaitingOnYou, formatWaitingBadgeCount } from "../tasks/waiting-on-you";
import { useWhatsNew } from "../updates/whats-new-context";
import { RailHelpMenu } from "../window/RailHelpMenu";
import { useWindowPage } from "../window/window-page-context";
import { orderSimpleSidebarAgents, stripMarkdownPreview } from "./simple-sidebar-order";

function accountInitials(account: OwnerProfile): string {
  const source = (account.name || "M").trim();
  const parts = source.split(/\s+/).filter(Boolean);
  const first = parts[0]?.[0] ?? "M";
  const last = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return `${first}${last}`.toUpperCase();
}

export interface SimpleSidebarProps {
  account: () => OwnerProfile;
  collapsed: () => boolean;
  onToggleCollapse: () => void;
  onOpenChat: () => void;
  onOpenPage: () => void;
}

export function SimpleSidebar(props: SimpleSidebarProps) {
  const { t } = useText();
  const layout = useLayout();
  const whatsNew = useWhatsNew();
  const windowPage = useWindowPage();
  const channels = useChannels();
  const { agentList, activeAgent, openAgentSetup, userHiddenAgents, userPausedAgentIds, mutedAgentIds } = useAgents();
  const { editAgent, setAgentHiddenByUser, setAgentMuted } = useAgentActions();
  const { activeServer } = useServers();
  const { agentUnreadReplies, conversations, markAgentChatRead, markAgentChatUnread } = useConversation();
  const { selectAgent, setGlobalSearchVisibility } = useNavigation();
  const { pinnedSidebarItems, pinSidebarItem, unpinSidebarItem } = useSidebar();
  const { agentStates, agentMoods } = createAgentActivity();
  const agentTasks = useAgentTasks();
  const { approvals, pendingPrompts } = useTurns();
  const hideAllowed = () => activeServer() !== undefined;

  const pinnedAgentIds = createMemo(
    () => new Set(pinnedSidebarItems().flatMap((item) => (item.kind === "agent" ? [item.id] : []))),
  );

  const currentOrder = () => layout.sidebarChatOrder();

  const visibleAgents = createMemo(() => {
    const hidden = new Set(userHiddenAgents().map((item) => item.agentId));
    const pinnedIds = pinnedAgentIds();
    const unread = agentUnreadReplies();
    const unreadIds = new Set(
      Object.entries(unread)
        .filter(([, count]) => count > 0)
        .map(([id]) => id),
    );
    const activityById = new Map<string, number>();
    const list = agentList().filter((agent) => !hidden.has(agent.id));
    for (const agent of list) {
      const messages = conversations[agent.id]?.messages;
      const last = messages && messages.length > 0 ? messages[messages.length - 1] : undefined;
      const raw = last?.createdAt ?? agent.updatedAt;
      const timestamp = raw ? Date.parse(raw) : Number.NaN;
      if (Number.isFinite(timestamp)) activityById.set(agent.id, timestamp);
    }
    return orderSimpleSidebarAgents(list, currentOrder(), { pinnedIds, unreadIds, activityById });
  });

  const visibleChannels = createMemo(() => channels.state.channels.filter((channel) => !channel.archived));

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

  const activeAgentId = () => (channels.state.selectedId ? "" : (activeAgent()?.id ?? ""));

  const openAgent = (agentId: string) => {
    channels.close();
    windowPage.showAgents();
    void selectAgent(agentId);
    props.onOpenChat();
  };

  const openAgentSettings = (agentId: string) => {
    channels.close();
    windowPage.showAgents();
    editAgent(agentId);
    props.onOpenChat();
  };

  const openChannel = (channelId: string) => {
    windowPage.showAgents();
    void channels.open(channelId);
    props.onOpenChat();
  };

  const openNewBot = () => {
    channels.close();
    windowPage.showAgents();
    openAgentSetup();
    props.onOpenChat();
  };

  const previewText = (agentId: string, state: SidebarAgentState | undefined): string => {
    if (state?.kind === "waiting") return t("app.simple.waiting");
    if (state?.kind === "working") return t("app.simple.working");
    const messages = conversations[agentId]?.messages;
    if (messages && messages.length > 0) {
      const last = messages[messages.length - 1];
      const text = last?.body ? stripMarkdownPreview(last.body) : "";
      if (text) return text;
      const workRunTitle = last?.actionMarker?.kind === "work-run" ? last.actionMarker.run.title.trim() : undefined;
      if (workRunTitle) return workRunTitle;
      const attachmentName = last?.attachments?.[0]?.name?.trim();
      if (attachmentName) return attachmentName;
    }
    return t("app.simple.noMessages");
  };

  const collapseLabel = () => (props.collapsed() ? t("app.simple.expandSidebar") : t("app.simple.collapseSidebar"));

  return (
    <aside class={["simple-sidebar", { "is-collapsed": props.collapsed() }]} aria-label={t("app.rail.agents")}>
      <div class="simple-sidebar-titlebar">
        <LabelTooltip content={collapseLabel()} placement="right">
          <LabelTooltipTrigger
            as={Button}
            type="button"
            variant="ghost"
            size="icon-sm"
            class="simple-sidebar-toggle"
            aria-label={collapseLabel()}
            aria-expanded={!props.collapsed()}
            onClick={props.onToggleCollapse}
          >
            <PanelLeft aria-hidden="true" />
          </LabelTooltipTrigger>
        </LabelTooltip>

        <Show when={!props.collapsed()}>
          <span class="simple-sidebar-brand-group">
            <AppLogo variant="production" class="simple-sidebar-logo" />
            <span class="simple-sidebar-brand">{t("app.simple.brand")}</span>
            <RailHelpMenu
              version={whatsNew.state.version}
              onOpenWhatsNew={whatsNew.reopen}
              onOpenUrl={appPort().openUrl}
              triggerClass={`${buttonVariants({ variant: "ghost", size: "icon-sm" })} simple-sidebar-icon-btn simple-sidebar-help-btn no-drag`}
              placement="bottom-start"
              tooltipPlacement="bottom"
            />
          </span>
          <div class="simple-sidebar-controls">
            <DropdownMenu.Root placement="bottom-end" gutter={4}>
              <DropdownMenu.Trigger
                class={[buttonVariants({ variant: "ghost", size: "icon-sm" }), "simple-sidebar-icon-btn", "no-drag"]}
                aria-label={t("sidebar.order.title")}
                title={t("sidebar.order.title")}
              >
                <ArrowDownWideNarrow aria-hidden="true" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  class="ui-action-menu sidebar-filter-menu-content"
                  aria-label={t("sidebar.order.title")}
                >
                  <DropdownMenu.RadioGroup
                    value={currentOrder()}
                    onChange={(value: string) => {
                      const order = SIDEBAR_CHAT_ORDERS.find((candidate) => candidate === value);
                      if (order) layout.setSidebarChatOrder(order);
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
            <LabelTooltip content={t("app.simple.newBot")} placement="bottom">
              <LabelTooltipTrigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon-sm"
                class="simple-sidebar-icon-btn"
                aria-label={t("app.simple.newBot")}
                onClick={openNewBot}
              >
                <Plus aria-hidden="true" />
              </LabelTooltipTrigger>
            </LabelTooltip>
          </div>
        </Show>
      </div>

      <Show when={!props.collapsed()}>
        <div class="simple-sidebar-search-wrap">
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
      </Show>

      <div class="simple-sidebar-scroll">
        <div class="simple-bot-list">
          <For each={visibleAgents()}>
            {(agent) => {
              const selected = () => windowPage.page() === "agents" && activeAgentId() === agent.id;
              const state = () => agentStates()[agent.id];
              const mood = () => agentMoods()[agent.id];
              const unread = () => (!userPausedAgentIds().has(agent.id) ? (agentUnreadReplies()[agent.id] ?? 0) : 0);
              const working = () => state()?.kind === "working";
              const waiting = () => state()?.kind === "waiting";
              const pinned = () => pinnedAgentIds().has(agent.id) || agent.executive === true;
              const explicitPinned = () => pinnedAgentIds().has(agent.id);
              const muted = () => mutedAgentIds().has(agent.id);
              const hasUnread = () => unread() > 0;

              const rowButton = (
                <ContextMenu.Root modal={false}>
                  <ContextMenu.Trigger
                    as="button"
                    type="button"
                    class={[
                      buttonVariants({ variant: "ghost" }),
                      "simple-bot-row",
                      {
                        "is-selected": selected(),
                        "is-working": working(),
                      },
                    ]}
                    aria-label={agent.name}
                    aria-current={selected() ? "page" : undefined}
                    onClick={() => openAgent(agent.id)}
                  >
                    <span class={["simple-bot-avatar", { "is-working": working() }]}>
                      <AgentAvatar agent={agent} mood={mood()} />
                      <Show when={waiting()}>
                        <span class="simple-status-dot is-attention" aria-hidden="true" />
                      </Show>
                      <Show when={!waiting() && !working() && unread() > 0}>
                        <span class="simple-status-dot is-unread" aria-hidden="true" />
                      </Show>
                    </span>
                    <Show when={!props.collapsed()}>
                      <span class="simple-bot-text">
                        <span class="simple-bot-title">
                          <span class="simple-bot-name">{agent.name}</span>
                          <Show when={pinned()}>
                            <Star class="simple-bot-star" aria-hidden="true" />
                          </Show>
                        </span>
                        <span class="simple-bot-preview">{previewText(agent.id, state())}</span>
                      </span>
                      <Show when={waiting() || working() || unread() > 0}>
                        <span class="simple-bot-meta">
                          <Show when={waiting()}>
                            <span class="simple-bot-badge is-attention">{t("app.simple.waiting")}</span>
                          </Show>
                          <Show when={!waiting() && working()}>
                            <span class="simple-bot-spinner" aria-hidden="true" />
                          </Show>
                          <Show when={!waiting() && !working() && unread() > 0}>
                            <span class="simple-bot-unread">{formatWaitingBadgeCount(unread())}</span>
                          </Show>
                        </span>
                      </Show>
                    </Show>
                  </ContextMenu.Trigger>
                  <ContextMenu.Portal>
                    <ContextMenu.Content class="agent-context-menu" aria-label={t("sidebar.agentMenu.label")}>
                      <Show when={agent.executive !== true}>
                        <ContextMenu.Item
                          data-cuelume-tap="toggle"
                          onSelect={() => {
                            const ref = { kind: "agent" as const, id: agent.id };
                            if (explicitPinned()) unpinSidebarItem(ref);
                            else pinSidebarItem(ref);
                          }}
                        >
                          <Show
                            when={explicitPinned()}
                            fallback={<Pin class="agent-context-icon size-4" aria-hidden="true" />}
                          >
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
                      <ContextMenu.Item
                        data-cuelume-tap="toggle"
                        onSelect={() => void setAgentMuted(agent.id, !muted())}
                      >
                        <Show
                          when={muted()}
                          fallback={<BellOff class="agent-context-icon size-4" aria-hidden="true" />}
                        >
                          <Bell class="agent-context-icon size-4" aria-hidden="true" />
                        </Show>
                        <span>{muted() ? t("sidebar.agentMenu.unmute") : t("sidebar.agentMenu.mute")}</span>
                      </ContextMenu.Item>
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
                </ContextMenu.Root>
              );

              return (
                <Show when={props.collapsed()} fallback={rowButton}>
                  <LabelTooltip content={agent.name} placement="right">
                    <LabelTooltipTrigger as="div" class="simple-bot-tooltip-wrap">
                      {rowButton}
                    </LabelTooltipTrigger>
                  </LabelTooltip>
                </Show>
              );
            }}
          </For>

          <Show when={visibleChannels().length > 0}>
            <For each={visibleChannels()}>
              {(channel) => {
                const selected = () => windowPage.page() === "agents" && channels.state.selectedId === channel.id;
                const channelButton = (
                  <Button
                    type="button"
                    variant="ghost"
                    class={["simple-bot-row", { "is-selected": selected() }]}
                    aria-label={channel.name}
                    aria-current={selected() ? "page" : undefined}
                    onClick={() => openChannel(channel.id)}
                  >
                    <span class="simple-channel-avatar">
                      <Hash aria-hidden="true" />
                    </span>
                    <Show when={!props.collapsed()}>
                      <span class="simple-bot-text">
                        <span class="simple-bot-name">{channel.name}</span>
                        <span class="simple-bot-preview">
                          {channel.lastMessage?.text ?? t("app.simple.noMessages")}
                        </span>
                      </span>
                    </Show>
                  </Button>
                );

                return (
                  <Show when={props.collapsed()} fallback={channelButton}>
                    <LabelTooltip content={channel.name} placement="right">
                      <LabelTooltipTrigger as="div" class="simple-bot-tooltip-wrap">
                        {channelButton}
                      </LabelTooltipTrigger>
                    </LabelTooltip>
                  </Show>
                );
              }}
            </For>
          </Show>

          <Show when={visibleAgents().length === 0 && !props.collapsed()}>
            <Button type="button" variant="ghost" class="simple-bot-empty" onClick={openNewBot}>
              <Plus aria-hidden="true" />
              <span>{t("app.simple.emptyCreate")}</span>
            </Button>
          </Show>
        </div>
      </div>

      <div class="simple-sidebar-nav-row">
        <LabelTooltip content={t("app.simple.tasks")} placement={props.collapsed() ? "right" : "top"}>
          <LabelTooltipTrigger
            as={Button}
            type="button"
            variant="ghost"
            size={props.collapsed() ? "icon-sm" : "sm"}
            class={["simple-nav-pill-btn", { "is-active": windowPage.page() === "tasks" }]}
            aria-label={t("app.simple.tasks")}
            onClick={(event: MouseEvent) => {
              const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
              windowPage.openTasks(target);
              props.onOpenPage();
            }}
          >
            <ListChecks aria-hidden="true" />
            <Show when={!props.collapsed()}>
              <span>{t("app.simple.tasks")}</span>
            </Show>
            <Show when={formatWaitingBadgeCount(tasksWaitingCount())}>
              {(badge) => <span class="simple-footer-badge">{badge()}</span>}
            </Show>
          </LabelTooltipTrigger>
        </LabelTooltip>

        <LabelTooltip content={t("app.rail.sessions")} placement={props.collapsed() ? "right" : "top"}>
          <LabelTooltipTrigger
            as={Button}
            type="button"
            variant="ghost"
            size={props.collapsed() ? "icon-sm" : "sm"}
            class={["simple-nav-pill-btn", { "is-active": windowPage.page() === "sessions" }]}
            aria-label={t("app.rail.sessions")}
            onClick={(event: MouseEvent) => {
              const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
              windowPage.openSessions(target);
              props.onOpenPage();
            }}
          >
            <Layers aria-hidden="true" />
            <Show when={!props.collapsed()}>
              <span>{t("app.rail.sessions")}</span>
            </Show>
          </LabelTooltipTrigger>
        </LabelTooltip>
      </div>

      <div class="simple-sidebar-footer">
        <LabelTooltip content={t("app.rail.settings")} placement={props.collapsed() ? "right" : "top"}>
          <LabelTooltipTrigger
            as={Button}
            type="button"
            variant="ghost"
            class="simple-account-btn"
            aria-label={t("app.rail.settings")}
            onClick={(event: MouseEvent) => {
              const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
              windowPage.openSettings(target);
              props.onOpenPage();
            }}
          >
            <span class="simple-account-initials">{accountInitials(props.account())}</span>
            <Show when={!props.collapsed()}>
              <span class="simple-account-name">{props.account().name || t("app.simple.brand")}</span>
            </Show>
          </LabelTooltipTrigger>
        </LabelTooltip>

        <div class="simple-footer-actions">
          <LabelTooltip content={t("app.rail.usage")} placement={props.collapsed() ? "right" : "top"}>
            <LabelTooltipTrigger
              as={Button}
              type="button"
              variant="ghost"
              size="icon-sm"
              class={["simple-footer-icon-btn", { "is-active": windowPage.page() === "usage" }]}
              aria-label={t("app.rail.usage")}
              onClick={(event: MouseEvent) => {
                const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
                windowPage.openUsage(target);
                props.onOpenPage();
              }}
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
              onClick={(event: MouseEvent) => {
                const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
                windowPage.openStats(target);
                props.onOpenPage();
              }}
            >
              <Flame aria-hidden="true" />
            </LabelTooltipTrigger>
          </LabelTooltip>

          <Show when={props.collapsed()}>
            <LabelTooltip content={t("app.rail.settings")} placement="right">
              <LabelTooltipTrigger
                as={Button}
                type="button"
                variant="ghost"
                size="icon-sm"
                class={["simple-footer-icon-btn", { "is-active": windowPage.page() === "settings" }]}
                aria-label={t("app.rail.settings")}
                onClick={(event: MouseEvent) => {
                  const target = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
                  windowPage.openSettings(target);
                  props.onOpenPage();
                }}
              >
                <Settings aria-hidden="true" />
              </LabelTooltipTrigger>
            </LabelTooltip>
          </Show>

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
    </aside>
  );
}
