import { Bot, CalendarClock, CarFront, Hash, Store } from "@marion/ui";
import type {
  GlobalSearchAction,
  GlobalSearchFile,
  GlobalSearchPage,
  GlobalSearchRoutine,
} from "@marion/ui/components/GlobalSearch";
import { useText } from "@marion/ui/text";
import { createEffect, createMemo, createSignal } from "solid-js";
import { formatMessageTime } from "./app-message-projection";
import { appPort } from "./app-port";
import { useAgents } from "./features/agents/agents-context";
import { useChannels } from "./features/channels/channels-context";
import { globalSearchChannels } from "./features/channels/global-search-channels";
import { useHandsOffEntry } from "./features/hands-off/hands-off-entry";
import { useServers } from "./features/servers/servers-context";
import { useSettings } from "./features/settings/settings-context";
import { useSettingsSearch } from "./features/settings/settings-search";
import {
  settingsSearchIcon,
  settingsSearchPlace,
  settingsSearchTitle,
} from "./features/settings/settings-search-index";
import { useUsage } from "./features/usage/usage-context";
import { useNavigation } from "./navigation";

const FILE_SEARCH_LIMIT = 50;

export function useGlobalSearchSources(open: () => boolean) {
  const { t, sourceText } = useText();
  const channels = useChannels();
  const { agentList, agentSetupOpen, creatingAgent, openAgentSetup, setSettingsRequest } = useAgents();
  const { selectAgent, globalSearchOpener } = useNavigation();
  const { activeServer } = useServers();
  const { setSkillsMarketplaceOpen } = useSettings();
  const settingsSearch = useSettingsSearch();
  const { openSchedule } = useUsage();
  const handsOffEntry = useHandsOffEntry();
  const [routines, setRoutines] = createSignal<GlobalSearchRoutine[]>([]);
  const [routinesLoading, setRoutinesLoading] = createSignal(false);
  let routineRequest = 0;

  const searchChannels = createMemo(() => globalSearchChannels(channels.state.channels, sourceText), { lazy: true });

  createEffect(
    () => (open() ? agentList() : null),
    (agents) => {
      const request = ++routineRequest;
      if (!agents) {
        setRoutinesLoading(false);
        return;
      }
      setRoutinesLoading(true);
      const names = new Map(agents.map((agent) => [agent.id, agent.name]));
      void Promise.all(
        agents.map((agent) =>
          appPort()
            .agent.listRoutines(agent.id)
            .catch(() => []),
        ),
      ).then((lists) => {
        if (request !== routineRequest) return;
        setRoutines(() =>
          lists.flat().map((routine) => ({
            id: routine.id,
            name: routine.name,
            agentId: routine.agentId,
            detail: names.get(routine.agentId) ?? "",
          })),
        );
        setRoutinesLoading(false);
      });
    },
  );

  async function searchFiles(query: string, cursor?: string): Promise<GlobalSearchPage<GlobalSearchFile>> {
    const page = await appPort().agent.searchConversationFiles({
      query,
      ...(cursor === undefined ? {} : { cursor }),
      limit: FILE_SEARCH_LIMIT,
    });
    return {
      results: page.results.map((result) => ({
        id: result.attachment.id,
        name: result.attachment.name,
        agentId: result.agentId,
        messageId: result.messageId,
        time: formatMessageTime(result.createdAt),
      })),
      nextCursor: page.nextCursor,
    };
  }

  function selectRoutine(routine: GlobalSearchRoutine): void {
    const agentId = routine.agentId;
    if (!agentId || (agentSetupOpen() && creatingAgent())) return;
    selectAgent(agentId);
    setSettingsRequest({ agentId, nonce: Date.now(), routine: { routineId: routine.id, name: routine.name } });
  }

  const actions = createMemo<GlobalSearchAction[]>(
    () => {
      const server = activeServer();
      const list: GlobalSearchAction[] = [
        {
          id: "new-agent",
          label: t("sidebar.new.agent"),
          group: "actions",
          icon: Bot,
          run: () => {
            channels.close();
            openAgentSetup();
          },
        },
      ];
      list.push({
        id: "new-channel",
        label: t("sidebar.new.channel"),
        group: "actions",
        icon: Hash,
        run: channels.create,
      });
      if (handsOffEntry.available())
        list.push({
          id: "hands-off",
          label: t("conversation.handsOff.open"),
          group: "actions",
          icon: CarFront,
          run: () => void handsOffEntry.enter(),
        });
      list.push({
        id: "marketplace",
        label: t("sidebar.topbar.openMarketplace"),
        group: "actions",
        icon: Store,
        run: () => setSkillsMarketplaceOpen(true),
      });
      if (server) {
        list.push({
          id: "schedule",
          label: t("routine.calendar.open"),
          group: "actions",
          icon: CalendarClock,
          run: () => openSchedule(server.id, globalSearchOpener()),
        });
      }
      for (const entry of settingsSearch.entries()) {
        list.push({
          id: `settings:${entry.id}`,
          label: settingsSearchTitle(entry, t),
          detail: settingsSearchPlace(entry, t),
          keywords: [...(entry.keywordKeys ?? []), ...(entry.descriptionKey ? [entry.descriptionKey] : [])]
            .map((key) => t(key))
            .join(" "),
          group: "settings",
          icon: settingsSearchIcon(entry),
          run: () => settingsSearch.open(entry, globalSearchOpener()),
        });
      }
      return list;
    },
    { lazy: true },
  );

  return {
    channels: searchChannels,
    routines,
    routinesLoading,
    actions,
    searchFiles: () => searchFiles,
    openChannel: (channelId: string) => void channels.open(channelId),
    selectRoutine,
  };
}
