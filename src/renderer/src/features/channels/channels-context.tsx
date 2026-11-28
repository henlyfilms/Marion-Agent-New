import { createContext, type ParentProps, untrack, useContext } from "solid-js";
import { noteAgentRequest } from "../../agent-requests";
import { useAuth } from "../account/account-context";
import { useAgents } from "../agents/agents-context";
import { useServers } from "../servers/servers-context";
import { useWindowPage } from "../window/window-page-context";
import { readChannelSelection, writeChannelSelection } from "./channel-selection";
import { type ChannelsController, createChannelsController } from "./channels-controller";
import { type ChannelsPort, channelsPort } from "./channels-port";

const ChannelsContext = createContext<ChannelsController>(undefined, { name: "Channels" });

export function useChannels(): ChannelsController {
  try {
    return useContext(ChannelsContext);
  } catch (cause) {
    throw new Error("Channels is unavailable outside its provider.", { cause });
  }
}

function ChannelsControllerProvider(props: ParentProps<{ controller: ChannelsController }>) {
  return <ChannelsContext value={props.controller}>{props.children}</ChannelsContext>;
}

export function ChannelsProvider(props: ParentProps) {
  const { activeServerId } = useServers();
  const { agentList, setAgentSetupOpen } = useAgents();
  const windowPage = useWindowPage();
  const { owner } = useAuth();
  const selectionServerId = untrack(activeServerId);
  const accountKey = () => owner()?.id ?? "loading";
  const port = (): ChannelsPort => {
    const base = channelsPort();
    return {
      ...base,
      agent: {
        ...base.agent,
        channelCommand: (command) => {
          const page = controller.state.page;
          if (command.type === "send" && page?.channel.id === command.channelId) {
            for (const member of page.channel.members) noteAgentRequest(selectionServerId, member.agentId);
          }
          return base.agent.channelCommand(command);
        },
      },
    };
  };
  const controller = createChannelsController({
    port,
    agents: agentList,
    scopeKey: accountKey,
    readSelection: (account) =>
      account === "loading" ? null : (readChannelSelection()[account]?.[selectionServerId] ?? null),
    writeSelection: (channelId) => {
      if (owner()) writeChannelSelection(accountKey(), selectionServerId, channelId);
    },
    remote: () => false,
    supported: () => true,
    deletionSupported: () => true,
    taskCancelSupported: () => true,
    isolationSupported: () => true,
    browserSupported: () => true,
    messageDeletionSupported: () => true,
    deletesAnyMessage: () => true,
    pictureSupported: () => true,
    contextActionsSupported: () => true,
    foldersMode: () => "local",
    beforeOpen: () => {
      setAgentSetupOpen(false);
      windowPage.showAgents();
    },
    canMarkRead: () => document.hasFocus() && !windowPage.conversationCovered(),
  });
  return <ChannelsControllerProvider controller={controller}>{props.children}</ChannelsControllerProvider>;
}
