import { Bot, Button, CheckCheck, ContextMenu, FolderPlus, Hash, Trash2, X } from "@marion/ui";
import { createSignal, For, Show } from "solid-js";
import { useText } from "../../text";
import { SidebarChannelRow } from "./SidebarChannelRow";
import { SidebarChatOrderSubmenu } from "./SidebarChatOrderSubmenu";
import { SidebarEmptyState } from "./SidebarEmptyState";
import { SidebarHiddenGroup } from "./SidebarHiddenGroup";
import { SidebarPinnedGroup } from "./SidebarPinnedGroup";
import { SidebarSectionList } from "./SidebarSectionList";
import { SidebarUnreadGroup, SidebarWaitingGroup } from "./SidebarWaitingGroup";
import { SIDEBAR_NO_LIST_FILTER } from "./sidebar-list-filter";
import { useSidebarScope } from "./sidebar-scope";
import { createSidebarSelectionGlide } from "./sidebar-selection-glide";

export function SidebarNav() {
  const {
    draggingKind,
    dropSidebarNativeDrag,
    filteredChats,
    orderedPeople,
    handleListDragLeave,
    layoutMutable,
    listFiltered,
    pending,
    props,
    reorderAnnouncement,
    resolvedPinnedItems,
    scrollFades,
    setAgentListElement,
    setListFilter,
    shownPeople,
    startCreateSection,
    unreadChats,
    updateSidebarNativeDrag,
    userHiddenAgentList,
    waitingChats,
  } = useSidebarScope();
  const { t } = useText();
  const [listContent, setListContent] = createSignal<HTMLDivElement>();
  createSidebarSelectionGlide(listContent, () => `${props.activeAgentId}:${props.activeChannelId ?? ""}`);
  const noChatShows = () =>
    resolvedPinnedItems().length === 0 &&
    waitingChats().length === 0 &&
    unreadChats().length === 0 &&
    filteredChats().length === 0;
  return (
    <nav
      ref={setAgentListElement}
      aria-label={t("sidebar.nav.label")}
      class={["agent-list", scrollFades.classes()]}
      style={{ "--agent-list-stuck-height": `${scrollFades.stuckHeight()}px` }}
      data-sidebar-dragging={draggingKind()}
      onDragOver={updateSidebarNativeDrag}
      onDragLeave={handleListDragLeave}
      onDrop={dropSidebarNativeDrag}
      onScroll={scrollFades.measure}
    >
      <div
        ref={(element) => {
          scrollFades.watch(element);
          setListContent(element);
        }}
        class="agent-list-content"
      >
        {props.listStart}
        <Show when={listFiltered() && noChatShows() && (props.showPeople === false || shownPeople().length === 0)}>
          <div class="sidebar-filter-empty">
            <p class="empty-search">{t("sidebar.filter.noMatch")}</p>
            <Button variant="secondary" size="sm" onClick={() => setListFilter(SIDEBAR_NO_LIST_FILTER)}>
              {t("sidebar.filter.clear")}
            </Button>
          </div>
        </Show>
        <Show
          when={
            !listFiltered() &&
            noChatShows() &&
            userHiddenAgentList().length === 0 &&
            (props.showPeople === false || orderedPeople().length === 0) &&
            pending.sectionEditor?.target.kind !== "create"
          }
        >
          <SidebarEmptyState />
        </Show>
        <SidebarPinnedGroup />
        <SidebarWaitingGroup />
        <SidebarUnreadGroup />
        <SidebarSectionList />
        <SidebarHiddenGroup />
        {props.listEnd}
        <Show when={props.showingArchivedChannels}>
          <section class="sidebar-chat-group sidebar-section" aria-label={t("sidebar.deletedChannels.title")}>
            <header>
              <Button
                variant="ghost"
                type="button"
                class="sidebar-section-toggle"
                aria-label={t("sidebar.deletedChannels.hide")}
                aria-expanded="true"
                onClick={() => props.onToggleArchivedChannels?.()}
              >
                <span class="sidebar-section-name">{t("sidebar.deletedChannels.title")}</span>
                <X class="sidebar-section-chevron size-4" aria-hidden="true" />
              </Button>
            </header>
            <div class="sidebar-section-collapse">
              <div class="sidebar-section-body">
                <For
                  each={props.deletedChannels}
                  fallback={<p class="sidebar-section-empty">{t("sidebar.deletedChannels.empty")}</p>}
                >
                  {(channel) => <SidebarChannelRow channel={channel} />}
                </For>
              </div>
            </div>
          </section>
        </Show>
        <span class="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {reorderAnnouncement()}
        </span>
      </div>
      <Show
        when={
          props.createSupported !== false ||
          props.onCreateChannel ||
          layoutMutable() ||
          props.onMarkAllRead ||
          props.onChatOrderChange ||
          props.onToggleArchivedChannels
        }
      >
        <ContextMenu.Root modal={false}>
          <ContextMenu.Trigger class="sidebar-list-context-trigger" aria-label={t("sidebar.nav.freeArea")} />
          <ContextMenu.Portal>
            <ContextMenu.Content class="agent-context-menu" aria-label={t("sidebar.nav.actions")}>
              <Show when={props.createSupported !== false}>
                <ContextMenu.Item onSelectAfterClose={() => props.onCreateAgent()}>
                  <Bot class="agent-context-icon size-4" aria-hidden="true" />
                  <span>{t("sidebar.new.agent")}</span>
                </ContextMenu.Item>
              </Show>
              <Show when={props.onCreateChannel}>
                <ContextMenu.Item onSelectAfterClose={() => props.onCreateChannel?.()}>
                  <Hash class="agent-context-icon size-4" aria-hidden="true" />
                  <span>{t("sidebar.new.channel")}</span>
                </ContextMenu.Item>
              </Show>
              <Show when={layoutMutable()}>
                <ContextMenu.Item onSelectAfterClose={() => startCreateSection()}>
                  <FolderPlus class="agent-context-icon size-4" aria-hidden="true" />
                  <span>{t("sidebar.new.section")}</span>
                </ContextMenu.Item>
              </Show>
              <Show when={props.onMarkAllRead}>
                <ContextMenu.Item disabled={!props.hasUnread} onSelect={() => props.onMarkAllRead?.()}>
                  <CheckCheck class="agent-context-icon size-4" aria-hidden="true" />
                  <span>{t("sidebar.markAllRead")}</span>
                </ContextMenu.Item>
              </Show>
              <Show when={props.onChatOrderChange}>
                <SidebarChatOrderSubmenu />
              </Show>
              <Show when={props.onToggleArchivedChannels}>
                <ContextMenu.Item onSelect={() => props.onToggleArchivedChannels?.()}>
                  <Trash2 class="agent-context-icon size-4" aria-hidden="true" />
                  <span>
                    {props.showingArchivedChannels
                      ? t("sidebar.deletedChannels.hide")
                      : t("sidebar.deletedChannels.title")}
                  </span>
                </ContextMenu.Item>
              </Show>
            </ContextMenu.Content>
          </ContextMenu.Portal>
        </ContextMenu.Root>
      </Show>
    </nav>
  );
}
