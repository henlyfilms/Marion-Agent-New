import { Button, CheckCheck, ContextMenu, EyeOff, Sparkles } from "@marion/ui";
import type { JSX } from "@solidjs/web";
import { For, Match, Show, Switch } from "solid-js";
import { useText } from "../../text";
import { SidebarAgentRow } from "./SidebarAgentRow";
import { SidebarChannelRow } from "./SidebarChannelRow";
import { SidebarChatOrderSubmenu } from "./SidebarChatOrderSubmenu";
import { useSidebarScope } from "./sidebar-scope";
import type { SidebarChatItem } from "./sidebar-types";

export function SidebarWaitingGroup() {
  const { props, waitingChats } = useSidebarScope();
  const { t } = useText();
  const learningCount = () => props.learning?.count ?? 0;
  return (
    <SidebarChatGroup
      chats={waitingChats()}
      count={waitingChats().length + learningCount()}
      title={t("sidebar.waiting.title")}
      label={t("sidebar.waiting.label", { count: waitingChats().length })}
      extra={
        <Show when={learningCount() > 0 ? props.learning : undefined}>
          {(learning) => (
            <Button
              variant="ghost"
              type="button"
              class="sidebar-learning-row"
              aria-label={t("sidebar.learning.label", { count: learning().count })}
              onClick={() => learning().onOpen()}
            >
              <Sparkles class="size-4" aria-hidden="true" />
              <span class="sidebar-learning-name">{t("sidebar.learning.title")}</span>
              <span class="sidebar-waiting-group-count cap-centered" aria-hidden="true">
                {learning().count}
              </span>
            </Button>
          )}
        </Show>
      }
    />
  );
}

export function SidebarUnreadGroup() {
  const { chatIsUnread, props, unreadChats } = useSidebarScope();
  const { t } = useText();
  const count = () => unreadChats().filter((chat) => chatIsUnread(chat.id)).length;
  return (
    <SidebarChatGroup
      chats={unreadChats()}
      count={count()}
      title={t("sidebar.unread.title")}
      label={t("sidebar.unread.label", { count: count() })}
      class="sidebar-unread-group"
      heading={(heading) => (
        <Show when={props.onChatOrderChange} fallback={<header>{heading()}</header>}>
          <ContextMenu.Root modal={false}>
            <ContextMenu.Trigger as="header">{heading()}</ContextMenu.Trigger>
            <ContextMenu.Portal>
              <ContextMenu.Content class="agent-context-menu" aria-label={t("sidebar.unread.actions")}>
                <Show when={props.onMarkAllRead}>
                  <ContextMenu.Item disabled={!props.hasUnread} onSelect={() => props.onMarkAllRead?.()}>
                    <CheckCheck class="agent-context-icon size-4" aria-hidden="true" />
                    <span>{t("sidebar.markAllRead")}</span>
                  </ContextMenu.Item>
                </Show>
                <ContextMenu.Item onSelect={() => props.onChatOrderChange?.("manual")}>
                  <EyeOff class="agent-context-icon size-4" aria-hidden="true" />
                  <span>{t("sidebar.unread.turnOff")}</span>
                </ContextMenu.Item>
                <SidebarChatOrderSubmenu />
              </ContextMenu.Content>
            </ContextMenu.Portal>
          </ContextMenu.Root>
        </Show>
      )}
    />
  );
}

function SidebarChatGroup(props: {
  chats: SidebarChatItem[];
  count: number;
  title: string;
  label: string;
  class?: string;
  heading?: (heading: () => JSX.Element) => JSX.Element;
  extra?: JSX.Element;
}) {
  const heading = () => (
    <h2 class="sidebar-waiting-group-name">
      {props.title}
      <Show when={props.count > 0}>
        <span class="sidebar-waiting-group-count cap-centered" aria-hidden="true">
          {props.count}
        </span>
      </Show>
    </h2>
  );
  return (
    <Show when={props.chats.length > 0 || props.count > 0}>
      <section class={["sidebar-chat-group sidebar-waiting-group", props.class]} aria-label={props.label}>
        {props.heading ? props.heading(heading) : <header>{heading()}</header>}
        {props.extra}
        <For each={props.chats}>
          {(chat) => (
            <Switch>
              <Match when={chat.kind === "agent" ? chat.agent : undefined}>
                {(agent) => <SidebarAgentRow agent={agent()} waiting />}
              </Match>
              <Match when={chat.kind === "channel" ? chat.channel : undefined}>
                {(channel) => <SidebarChannelRow channel={channel()} waiting />}
              </Match>
            </Switch>
          )}
        </For>
      </section>
    </Show>
  );
}
