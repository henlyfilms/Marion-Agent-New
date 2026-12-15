import { createMemo } from "solid-js";
import { usePlatform } from "../../platform";
import { useAgentActions } from "../agents/agent-actions";
import { useAgents } from "../agents/agents-context";
import { useServerSettings } from "../servers/server-settings";
import { useServers } from "../servers/servers-context";
import { useWindowPage } from "../window/window-page-context";
import { useSettings } from "./settings-context";
import { SETTINGS_SEARCH_ENTRIES, type SettingsSearchEntry } from "./settings-search-index";
import { settingsRowShown, settingsTabShown } from "./settings-tabs";

export function useSettingsSearch() {
  const platform = usePlatform();
  const settings = useSettings();
  const serverSettings = useServerSettings();
  const { activeServer } = useServers();
  const { activeAgent } = useAgents();
  const { editAgent } = useAgentActions();
  const windowPage = useWindowPage();

  const entries = createMemo(() => {
    const window = { platform: platform.appInfo()?.platform, chatWindow: platform.chatWindow !== null };
    const server = activeServer();
    const agent = activeAgent();
    return SETTINGS_SEARCH_ENTRIES.filter((entry) => {
      if (entry.target.kind === "app")
        return settingsTabShown(entry.target.tab, window) && settingsRowShown(entry, window.platform);
      return entry.target.kind === "server" ? server !== undefined : agent !== undefined;
    });
  });

  function open(entry: SettingsSearchEntry, trigger: HTMLElement | null): void {
    const target = entry.target;
    switch (target.kind) {
      case "app":
        if (target.anchor) settings.openAppSettingRow(target.tab, target.anchor, trigger);
        else settings.openAppSettings(trigger, target.tab);
        return;
      case "server": {
        const server = activeServer();
        if (!server) return;
        serverSettings.openServerSettingRow(server.id, trigger, {
          section: target.section,
          anchor: target.anchor ?? null,
          provider: target.provider ?? null,
        });
        return;
      }
      case "bot": {
        const agent = activeAgent();
        if (!agent) return;
        windowPage.showAgents();
        editAgent(agent.id);
        return;
      }
    }
  }

  return { entries, open };
}
