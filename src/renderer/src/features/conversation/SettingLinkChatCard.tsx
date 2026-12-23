import type { SettingLinkId } from "@marion/contracts/ipc";
import type { AgentMessage } from "@marion/ui/data";
import {
  AGENT_SETTING_LINK_ROWS,
  AGENT_SETTINGS_PAGE_TITLE,
  type AgentSettingLinkId,
  isAgentSettingLinkId,
} from "@marion/ui/features/conversation/agent-setting-links";
import { SettingLinkCard } from "@marion/ui/features/conversation/SettingLinkCard";
import { useText } from "@marion/ui/text";
import { Show } from "solid-js";
import { usePlatform } from "../../platform";
import { appSettingLinkTarget } from "../settings/setting-link-targets";
import { navItem } from "../settings/settings-tabs";
import { useConversationViewScope } from "./conversation-scope";
import type { ConversationProps } from "./conversation-types";

export interface SettingLinkChatCardProps {
  settingId: SettingLinkId;
  agent: { id: string; name: string } | null;
  onOpenAgentSetting: (agentId: string, settingId: AgentSettingLinkId) => void;
  appSettingOpener?: ConversationProps["appSettingOpener"];
}

export function SettingLinkChatCard(props: SettingLinkChatCardProps) {
  return (
    <Show when={props.settingId !== "credits.explainer"}>
      <SettingRowChatCard {...props} />
    </Show>
  );
}

function SettingRowChatCard(props: SettingLinkChatCardProps) {
  const { t } = useText();
  const platform = usePlatform();
  const card = () => {
    const settingId = props.settingId;
    if (isAgentSettingLinkId(settingId)) {
      const row = AGENT_SETTING_LINK_ROWS[settingId];
      const agent = props.agent;
      const path = [agent?.name ?? "", t("agentSettings.title")].filter(Boolean);
      if (row.page) path.push(t(AGENT_SETTINGS_PAGE_TITLE[row.page]));
      return {
        title: t(row.title),
        path,
        open: !agent ? undefined : () => props.onOpenAgentSetting(agent.id, settingId),
        note: agent ? undefined : t("chat.settingLink.agentChatOnly"),
      };
    }
    if (settingId === "credits.explainer") return { title: "", path: [], open: undefined, note: undefined };
    const open = props.appSettingOpener?.(settingId);
    if (settingId === "usage.billing")
      return {
        title: t("usage.view.billing"),
        path: [t("usage.panel.title"), t("usage.view.billing")],
        open,
        note: open ? undefined : t("chat.settingLink.desktopOnly"),
      };
    const target = appSettingLinkTarget(settingId, platform.appInfo()?.platform);
    return {
      title: t(target.row),
      path: [t("app.settingsPage.title"), t(navItem(target.tab).titleKey)],
      open,
      note: props.appSettingOpener ? undefined : t("chat.settingLink.desktopOnly"),
    };
  };
  return <SettingLinkCard title={card().title} path={card().path} onOpen={card().open} note={card().note} />;
}

export function useThreadSettingLinkCard() {
  const { props, channel, openAgentSettingRow } = useConversationViewScope();
  return (message: AgentMessage) => {
    const marker = message.actionMarker;
    if (marker?.kind !== "setting-link") return undefined;
    const agent = props.agent;
    return (
      <SettingLinkChatCard
        settingId={marker.settingId}
        agent={channel || !agent ? null : { id: agent.id, name: agent.name }}
        onOpenAgentSetting={openAgentSettingRow}
        appSettingOpener={props.appSettingOpener}
      />
    );
  };
}
