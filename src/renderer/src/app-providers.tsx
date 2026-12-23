import { type ChatWindowTarget, LOCAL_SERVER_ID } from "@marion/contracts/ipc";
import { HiddenProvidersProvider } from "@marion/ui/components/provider-visibility";
import type { JSX } from "@solidjs/web";
import { createEffect, type ParentProps, Show, untrack } from "solid-js";
import { AnsweredPromptsProvider } from "./answered-prompts";
import { AppBootstrap } from "./app-bootstrap";
import { AuthProvider } from "./features/account/account-context";
import { AgentTasksProvider } from "./features/agent-tasks/agent-tasks-context";
import { AgentThreadsProvider } from "./features/agent-threads/agent-threads-context";
import { writeThreadTabs } from "./features/agent-threads/thread-tabs-storage";
import { AgentActionsProvider } from "./features/agents/agent-actions";
import { AgentEventBridge } from "./features/agents/agent-event-bridge";
import { AgentReadTrackingProvider } from "./features/agents/agent-read-tracking";
import { AGENT_SELECTION_STORAGE_KEY, forgetAgentSelections } from "./features/agents/agent-selection";
import { AgentsProvider, useAgents } from "./features/agents/agents-context";
import { BrowserTabsProvider } from "./features/browser/browser-context";
import { ServerBrowserWindowBridge } from "./features/browser/ServerBrowserWindowBridge";
import { ChannelsProvider } from "./features/channels/channels-context";
import { readStoredComposerDrafts } from "./features/conversation/composer-draft-storage";
import { ConversationProvider } from "./features/conversation/conversation-context";
import {
  closeBrowserWindowWithServerScope,
  createServerConversationState,
  createStableConversationState,
  followBrowserWindowEvents,
} from "./features/conversation/conversation-controller";
import { ConversationControllerProvider } from "./features/conversation/conversation-controller-context";
import { CustomAgentsProvider } from "./features/custom-agents/custom-agents-context";
import { CustomProvidersProvider } from "./features/custom-providers/custom-providers-context";
import { ProviderDetectionProvider } from "./features/custom-providers/provider-detection-context";
import { DynamicIslandBridge } from "./features/dynamic-island/dynamic-island-bridge";
import { DynamicIslandProvider } from "./features/dynamic-island/dynamic-island-context";
import { MarionCodeProvider } from "./features/marion-code/marion-code-context";
import { SetupProvider } from "./features/onboarding/onboarding-context";
import { BotMoveDialog, BotMoveProvider } from "./features/servers/bot-move";
import { ServerScopeProvider } from "./features/servers/server-scope";
import { ServerSelectionProvider } from "./features/servers/server-selection";
import { ServerSettingsProvider } from "./features/servers/server-settings";
import { ServerSwitchProvider } from "./features/servers/server-switch";
import { ServersProvider, useServers } from "./features/servers/servers-context";
import { SettingsProvider, useSettings } from "./features/settings/settings-context";
import { SidebarProvider } from "./features/sidebar/sidebar-context";
import { PresenceProvider } from "./features/team/team-context";
import { UpdatesProvider } from "./features/updates/updates-context";
import { WhatsNewProvider } from "./features/updates/whats-new-context";
import { UsageProvider } from "./features/usage/usage-context";
import { WindowPageProvider } from "./features/window/window-page-context";
import { I18nProvider } from "./i18n-context";
import { LayoutProvider } from "./layout";
import { NavigationProvider } from "./navigation";
import { PlatformProvider, usePlatform } from "./platform";
import { createHiddenProviders } from "./provider-visibility";
import { ProvidersProvider } from "./providers";
import { readRestoreLastWorkspace } from "./restore-workspace-preference";
import { TurnsProvider } from "./turns";
import { UiErrorsProvider } from "./ui-errors";

export interface AppProps {
  landingPreview?: boolean | undefined;
  peopleEnabled?: boolean | undefined;
  chatWindow?: ChatWindowTarget | null | undefined;
}

export function AppProviders(props: ParentProps<AppProps>): JSX.Element {
  if (!props.chatWindow && !props.landingPreview && !readRestoreLastWorkspace()) startWithoutLastWorkspace();
  const stableConversation = createStableConversationState(
    { onTypingChange: () => undefined },
    !props.chatWindow,
    readStoredComposerDrafts(),
  );
  if (!props.chatWindow) followBrowserWindowEvents(stableConversation);
  return (
    <PlatformProvider
      landingPreview={props.landingPreview}
      peopleEnabled={props.peopleEnabled}
      chatWindow={props.chatWindow}
    >
      <I18nProvider>
        <AuthProvider>
          <SetupProvider>
            <WhatsNewProvider>
              <SettingsProvider>
                <LayoutProvider>
                  <UpdatesProvider>
                    <ServersProvider>
                      <DynamicIslandProvider>
                        <ServerSettingsProvider>
                          <ServerSwitchProvider>
                            <AnsweredPromptsProvider>
                              <UiErrorsProvider>
                                <UsageProvider>
                                  <WindowPageProvider>
                                    <MarionCodeProvider>
                                      <AgentReadTrackingProvider>
                                        <Show when={!props.chatWindow}>
                                          <AppBootstrap />
                                        </Show>
                                        <ServerScopeBoundary stableConversation={stableConversation}>
                                          {props.children}
                                        </ServerScopeBoundary>
                                      </AgentReadTrackingProvider>
                                    </MarionCodeProvider>
                                  </WindowPageProvider>
                                </UsageProvider>
                              </UiErrorsProvider>
                            </AnsweredPromptsProvider>
                          </ServerSwitchProvider>
                        </ServerSettingsProvider>
                      </DynamicIslandProvider>
                    </ServersProvider>
                  </UpdatesProvider>
                </LayoutProvider>
              </SettingsProvider>
            </WhatsNewProvider>
          </SetupProvider>
        </AuthProvider>
      </I18nProvider>
    </PlatformProvider>
  );
}

function startWithoutLastWorkspace(): void {
  forgetAgentSelections(AGENT_SELECTION_STORAGE_KEY);
  writeThreadTabs({});
}

function ServerScopeBoundary(props: ParentProps<ScopedConversationProps>): JSX.Element {
  const { activeServerId, computers, serverScopeKey } = useServers();
  const { followComputer, readComputerPreferencesSoon } = useSettings();
  createEffect(serverScopeKey, () => followComputer(untrack(activeServerId)), { defer: true });
  createEffect(
    () => computers().computers.some(({ id, state }) => id === activeServerId() && state === "online"),
    (online) => {
      if (online) readComputerPreferencesSoon();
    },
    { defer: true },
  );
  return (
    <Show keyed when={serverScopeKey()}>
      <ScopedProviders stableConversation={props.stableConversation}>{props.children}</ScopedProviders>
    </Show>
  );
}

interface ScopedConversationProps {
  stableConversation: ReturnType<typeof createStableConversationState>;
}

function ScopedHiddenProviders(props: ParentProps): JSX.Element {
  const { agentStatus } = useAgents();
  const hiddenProviders = createHiddenProviders(agentStatus);
  return <HiddenProvidersProvider hidden={hiddenProviders}>{props.children}</HiddenProvidersProvider>;
}

function ScopedProviders(props: ParentProps<ScopedConversationProps>): JSX.Element {
  const platform = usePlatform();
  const { activeServerId } = useServers();
  const keepSidePanelFiles = !platform.chatWindow && untrack(activeServerId) === LOCAL_SERVER_ID;
  if (!platform.chatWindow) closeBrowserWindowWithServerScope(props.stableConversation);
  const conversationController = {
    ...props.stableConversation,
    ...createServerConversationState(keepSidePanelFiles),
  };
  return (
    <CustomProvidersProvider>
      <CustomAgentsProvider>
        <ProviderDetectionProvider>
          <ConversationControllerProvider controller={conversationController}>
            <PresenceProvider>
              <AgentsProvider>
                <ScopedHiddenProviders>
                  <ChannelsProvider>
                    <ProvidersProvider>
                      <TurnsProvider>
                        <AgentTasksProvider>
                          <AgentThreadsProvider>
                            <ConversationProvider>
                              <BrowserTabsProvider>
                                <SidebarProvider>
                                  <NavigationProvider>
                                    <ServerSelectionProvider>
                                      <BotMoveProvider>
                                        <AgentActionsProvider>
                                          <ServerScopeProvider>
                                            <AgentEventBridge />
                                            <Show when={!platform.chatWindow}>
                                              <DynamicIslandBridge />
                                              <ServerBrowserWindowBridge />
                                            </Show>
                                            <BotMoveDialog />
                                            {props.children}
                                          </ServerScopeProvider>
                                        </AgentActionsProvider>
                                      </BotMoveProvider>
                                    </ServerSelectionProvider>
                                  </NavigationProvider>
                                </SidebarProvider>
                              </BrowserTabsProvider>
                            </ConversationProvider>
                          </AgentThreadsProvider>
                        </AgentTasksProvider>
                      </TurnsProvider>
                    </ProvidersProvider>
                  </ChannelsProvider>
                </ScopedHiddenProviders>
              </AgentsProvider>
            </PresenceProvider>
          </ConversationControllerProvider>
        </ProviderDetectionProvider>
      </CustomAgentsProvider>
    </CustomProvidersProvider>
  );
}
