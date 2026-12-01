import { ArrowDownWideNarrow, Bot, Button, Check, DropdownMenu, FolderPlus, Hash } from "@marion/ui";
import { For, Show } from "solid-js";
import { useText } from "../../text";
import { SidebarFilterMenu } from "./SidebarFilterMenu";
import { PlusIcon, SearchIcon } from "./SidebarIcons";
import { useSidebarScope } from "./sidebar-scope";
import { SIDEBAR_CHAT_ORDER_LABEL, SIDEBAR_CHAT_ORDERS } from "./sidebar-types";

export function SidebarSearch() {
  const { layoutMutable, props, startCreateSection } = useSidebarScope();
  const { t } = useText();
  const currentOrder = () => props.chatOrder ?? "manual";
  return (
    <div class="sidebar-search-wrap">
      <Button
        variant="ghost"
        type="button"
        class="search-field sidebar-search-trigger"
        aria-label={t("conversation.globalSearch.title")}
        aria-haspopup="dialog"
        aria-hidden={props.compact ? "true" : undefined}
        tabindex={props.compact ? -1 : 0}
        onClick={props.onOpenSearch}
      >
        <SearchIcon />
        <span class="sidebar-search-placeholder">{t("common.search")}</span>
      </Button>
      <Show when={props.onChatOrderChange}>
        {(onChatOrderChange) => (
          <DropdownMenu.Root placement="bottom-end" gutter={4}>
            <DropdownMenu.Trigger
              class="sidebar-icon-button sidebar-sort-button no-drag"
              aria-label={t("sidebar.order.title")}
              aria-hidden={props.compact ? "true" : undefined}
              tabindex={props.compact ? -1 : 0}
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
                    if (order) onChatOrderChange()(order);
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
        )}
      </Show>
      <SidebarFilterMenu />
      <Show when={props.createSupported !== false || props.onCreateChannel || layoutMutable()}>
        <DropdownMenu.Root placement="bottom-end" gutter={4}>
          <DropdownMenu.Trigger
            class="sidebar-icon-button sidebar-new-button no-drag"
            aria-label={props.onCreateChannel ? t("sidebar.new.menuWithChannel") : t("sidebar.new.menu")}
            aria-hidden={props.compact ? "true" : undefined}
            tabindex={props.compact ? -1 : 0}
          >
            <PlusIcon />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content>
              <Show when={props.createSupported !== false}>
                <DropdownMenu.Item onSelectAfterClose={props.onCreateAgent}>
                  <Bot aria-hidden="true" />
                  {t("sidebar.new.agent")}
                </DropdownMenu.Item>
              </Show>
              <Show when={props.onCreateChannel}>
                <DropdownMenu.Item onSelectAfterClose={() => props.onCreateChannel?.()}>
                  <Hash aria-hidden="true" />
                  {t("sidebar.new.channel")}
                </DropdownMenu.Item>
              </Show>
              <Show when={layoutMutable()}>
                <DropdownMenu.Item onSelectAfterClose={() => startCreateSection()}>
                  <FolderPlus aria-hidden="true" />
                  {t("sidebar.new.section")}
                </DropdownMenu.Item>
              </Show>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </Show>
      <Button
        variant="ghost"
        type="button"
        class="sidebar-compact-search"
        aria-label={t("conversation.globalSearch.title")}
        aria-haspopup="dialog"
        aria-hidden={props.compact ? undefined : "true"}
        tabindex={props.compact ? 0 : -1}
        onClick={props.onOpenSearch}
      >
        <SearchIcon />
      </Button>
    </div>
  );
}
