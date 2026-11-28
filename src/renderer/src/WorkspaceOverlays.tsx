import { LOCAL_SERVER_ID, type OwnerProfile, type ServerSummary } from "@openbot/contracts/ipc";
import { isAgentAccount } from "@openbot/ui/components/provider-accounts";
import type { AcpRegistrySettingsApi } from "@openbot/ui/features/custom-providers/AcpRegistrySettings";
import type { CustomAgentSettingsApi } from "@openbot/ui/features/custom-providers/CustomAgentSettings";
import { providerDiagnosticsText } from "@openbot/ui/features/provider-diagnostics/provider-diagnostics";
import { sidebarAgentOrder } from "@openbot/ui/features/sidebar/sidebar-agent-order";
import { currentText } from "@openbot/ui/text";
import { createEffect, createMemo, Loading, Show } from "solid-js";
import { actionToast } from "./action-toast";
import { appPort } from "./app-port";
import { useAuth } from "./features/account/account-context";
import { useAgents } from "./features/agents/agents-context";
import { desktopBrowserProfileCalls } from "./features/browser/browser-profiles-port";
import { createBrowserProfilesStore } from "./features/browser/stores/browser-profiles-store";
import { useConnectors } from "./features/connectors/connectors-context";
import { desktopCrmHost } from "./features/crm/crm-port";
import { useCustomAgents } from "./features/custom-agents/custom-agents-context";
import { useCustomProviders } from "./features/custom-providers/custom-providers-context";
import { useProviderDetection } from "./features/custom-providers/provider-detection-context";
import type { ServerStorageOptions } from "./features/files/ServerStoragePanel";
import { useSetup } from "./features/onboarding/onboarding-context";
import { mcpToolRuntimeNote } from "./features/servers/mcp-servers";
import { serverCanAdminister } from "./features/servers/server-capabilities";
import { useServerSelection } from "./features/servers/server-selection";
import { useServerSettings } from "./features/servers/server-settings";
import { useServerSwitch } from "./features/servers/server-switch";
import { useServers } from "./features/servers/servers-context";
import type { HostProviderSettings } from "./features/settings/ProviderSettingsSection";
import { useSettings } from "./features/settings/settings-context";
import { useSidebar } from "./features/sidebar/sidebar-context";
import { codexLiveAccess as codexLiveAccessOf } from "./features/speech/codex-live-access";
import { useUpdates } from "./features/updates/updates-context";
import { useWhatsNew } from "./features/updates/whats-new-context";
import { usePlanLimitRows } from "./features/usage/plan-limit-rows";
import { createLinkAccountStore } from "./features/vault/stores/link-account-store";
import { createVaultStore } from "./features/vault/stores/vault-store";
import { desktopVaultCalls } from "./features/vault/vault-port";
import { useWindowPage } from "./features/window/window-page-context";
import { useGlobalSearchSources } from "./global-search-sources";
import { SettingsModal } from "./lazy-views";
import { useNavigation } from "./navigation";
import { usePlatform } from "./platform";
import { useProviders } from "./providers";
import {
  ChannelCreateOverlay,
  GlobalSearchOverlay,
  MarketplaceOverlay,
  ServerSettingsOverlay,
  SharedAgentInstallOverlay,
} from "./WorkspaceOverlayViews";

interface AccountProps {
  account: () => OwnerProfile;
}

export function WorkspaceOverlays(props: AccountProps) {
  const { skillsMarketplaceOpen } = useSettings();
  const connectors = useConnectors();
  createEffect(skillsMarketplaceOpen, (open) => {
    if (!open) return;
    connectors.active.reload();
  });
  return (
    <>
      <SharedAgentInstall />
      <ServerSettings />
      <AppSettings account={props.account} />
      <GlobalMessageSearch />
      <ChannelCreateOverlay />
    </>
  );
}

export function SkillsMarketplace() {
  const {
    skillsMarketplaceOpen,
    setSkillsMarketplaceOpen,
    pendingPluginSlug,
    setPendingPluginSlug,
    pendingPluginConnect,
    setPendingPluginConnect,
    pendingMarketplaceListing,
    setPendingMarketplaceListing,
    pendingMcpSignIn,
    setPendingMcpSignIn,
    setMcpSignIns,
  } = useSettings();
  const { agentList, activeAgent, agentStatus, agentSetupOpen, creatingAgent } = useAgents();
  const { toolRuntimeStatuses } = useProviders();
  const { selectAgent } = useNavigation();
  const { activeServer } = useServers();
  const { openInstalledMarketplaceAgent } = useServerSelection();
  const connectors = useConnectors();
  const platform = usePlatform();
  const mcpRuntimeNote = () => (activeServer() ? mcpToolRuntimeNote(toolRuntimeStatuses().bun) : null);
  createEffect(skillsMarketplaceOpen, (open) => {
    if (!open) setPendingMcpSignIn(null);
  });

  return (
    <MarketplaceOverlay
      open={skillsMarketplaceOpen()}
      onOpenChange={setSkillsMarketplaceOpen}
      server={activeServer()}
      agents={agentList()}
      activeAgentId={activeAgent()?.id ?? ""}
      composerAvailable={agentStatus().phase === "ready" && !(agentSetupOpen() && creatingAgent())}
      onOpenAgent={selectAgent}
      onAgentInstalled={openInstalledMarketplaceAgent}
      pluginSlug={pendingPluginSlug()}
      pluginConnect={pendingPluginConnect()}
      onPluginSlugConsumed={() => {
        setPendingPluginSlug(null);
        setPendingPluginConnect(false);
      }}
      marketplaceListing={pendingMarketplaceListing()}
      onMarketplaceListingConsumed={() => setPendingMarketplaceListing(null)}
      connectors={connectors.active}
      macOS={platform.appInfo() ? platform.appInfo()?.platform === "darwin" : undefined}
      mcpToolRuntimeNote={mcpRuntimeNote()}
      mcpSignInRequest={pendingMcpSignIn()}
      onMcpSignInRequestHandled={() => setPendingMcpSignIn(null)}
      onMcpSignIns={(serverId, states) => setMcpSignIns({ serverId, states })}
    />
  );
}

function SharedAgentInstall() {
  const { pendingAgentTemplateId, setPendingAgentTemplateId } = useSettings();
  const { openInstalledMarketplaceAgent } = useServerSelection();
  const { activeServer } = useServers();

  return (
    <SharedAgentInstallOverlay
      templateId={pendingAgentTemplateId()}
      server={activeServer()}
      onOpenLink={(url) => void appPort().openUrl(url)}
      onClose={() => setPendingAgentTemplateId(null)}
      onInstalled={openInstalledMarketplaceAgent}
    />
  );
}

function ServerSettings() {
  const windowPage = useWindowPage();
  const usageRows = usePlanLimitRows();
  const platform = usePlatform();
  const { activeServer } = useServers();
  const { selectAgent, selectGlobalSearchMessage } = useNavigation();
  const { selectServer } = useServerSelection();
  const { setPendingAgentSelection } = useServerSwitch();
  const { agentList, agentStatus } = useAgents();
  const { setupState, saveSetup } = useSetup();
  const { setSkillsMarketplaceOpen, setPendingPluginSlug, setPendingPluginConnect } = useSettings();
  const {
    providerRuntimeStatuses,
    providerAvailableVersions,
    providerRuntimeDownloadsAvailable,
    downloadProviderRuntime,
    startProviderUpdate,
    cancelProviderRuntimeDownload,
    cancelProviderSignIn,
    openProviderInstallGuide,
    setProviderOn,
    measureProviderDownload,
    removeProviderDownload,
    providerAccounts,
    restartProvider,
    cancelProviderRestart,
    chooseInstalledCli,
    connection,
    providerKeys,
  } = useProviders();
  const localEndpoints = useCustomProviders();
  const localAgents = useCustomAgents();
  const detection = useProviderDetection();
  const customAgents: CustomAgentSettingsApi = {
    get agents() {
      return localAgents.customAgents();
    },
    save: localAgents.saveCustomAgent,
    remove: localAgents.deleteCustomAgent,
    check: localAgents.checkCustomAgent,
    get restartPending() {
      return agentStatus().providers?.some((provider) => provider.id === "acp" && provider.restartPending) === true;
    },
    get lastError() {
      return agentStatus().providers?.find((provider) => provider.id === "acp")?.lastError;
    },
    get diagnostics() {
      const status = agentStatus().providers?.find((provider) => provider.id === "acp");
      return status ? providerDiagnosticsText(status) : undefined;
    },
    restart: () => restartProvider("acp"),
    cancelRestart: () => cancelProviderRestart("acp"),
  };
  const {
    openServerSettings,
    serverSettingsTarget,
    serverSettingsSection,
    setServerSettingsShownSection,
    serverSettingsOpenRequest,
    serverSettingsOpen,
    setServerSettingsOpen,
    serverSettingsRestoreTarget,
  } = useServerSettings();
  const browserProfileServerId = createMemo(() => serverSettingsTarget()?.id);
  const browserProfiles = createMemo(() => {
    const calls = desktopBrowserProfileCalls(browserProfileServerId());
    return createBrowserProfilesStore(() => calls);
  });
  const vault = createMemo(() => {
    const serverId = serverSettingsTarget()?.id;
    if (serverId === undefined) return undefined;
    return {
      store: createVaultStore(desktopVaultCalls()),
      apiKeys: true,
      twoStep: true,
      link: createLinkAccountStore(),
      nearAgents: agentList,
      listAgents: () => appPort().agent.listAgents(serverId),
    };
  });
  const openOnServer = (server: ServerSummary, agentId: string, open: () => void) => {
    setServerSettingsOpen(false);
    if (server.active) return open();
    void selectServer(server.id).then((selected) => {
      if (selected) setPendingAgentSelection(agentId);
    });
  };

  const registryApis = new Map<string, AcpRegistrySettingsApi>();
  function registryFor(server: ServerSummary): AcpRegistrySettingsApi {
    const existing = registryApis.get(server.id);
    if (existing) return existing;
    const api: AcpRegistrySettingsApi = {
      search: (query) => appPort().acpRegistry.search(query, server.id),
      status: () => appPort().acpRegistry.status(server.id),
      install: async (input) => {
        const result = await appPort().acpRegistry.install(input, server.id);
        await localAgents.refreshCustomAgents();
        return result;
      },
      cancel: (id) => appPort().acpRegistry.cancel(id, server.id),
      remove: (id) => appPort().acpRegistry.remove(id, server.id),
    };
    registryApis.set(server.id, api);
    return api;
  }
  const providerSettings = (server: ServerSummary): HostProviderSettings | undefined => {
    if (!server.active) return undefined;
    const endpoints = localEndpoints;
    const detectionOf = () => detection;
    return {
      get defaultProvider() {
        const state = setupState();
        return state ? { ...state, save: saveSetup } : undefined;
      },
      get agentStatus() {
        return agentStatus();
      },
      get providerRuntimeStatuses() {
        return providerRuntimeDownloadsAvailable() ? providerRuntimeStatuses() : undefined;
      },
      get providerAvailableVersions() {
        return providerRuntimeDownloadsAvailable() ? providerAvailableVersions() : undefined;
      },
      get onUpdateProvider() {
        return providerRuntimeDownloadsAvailable() ? startProviderUpdate : undefined;
      },
      get onDownloadProvider() {
        return providerRuntimeDownloadsAvailable() ? downloadProviderRuntime : undefined;
      },
      get onCancelProviderDownload() {
        return providerRuntimeDownloadsAvailable() ? cancelProviderRuntimeDownload : undefined;
      },
      get customProviders() {
        return endpoints.customProviders();
      },
      onAddCustomProvider: endpoints.saveCustomProvider,
      onDeleteCustomProvider: endpoints.deleteCustomProvider,
      onUpdateCustomProvider: endpoints.updateCustomProvider,
      customProviderHarnessChoice: false,
      get providerKeys() {
        return providerRuntimeDownloadsAvailable() ? providerKeys() : undefined;
      },
      get connection() {
        return providerRuntimeDownloadsAvailable() ? connection : undefined;
      },
      get onCancelProviderSignIn() {
        return providerRuntimeDownloadsAvailable() ? cancelProviderSignIn : undefined;
      },
      get onInstallProvider() {
        return providerRuntimeDownloadsAvailable() ? openProviderInstallGuide : undefined;
      },
      onSetProviderOn: setProviderOn,
      onMeasureProviderDownload: measureProviderDownload,
      onRemoveProviderDownload: removeProviderDownload,
      get providerUsers() {
        return Object.fromEntries(
          (agentStatus().providers ?? []).map((provider) => [
            provider.id,
            agentList()
              .filter((agent) => agent.provider === provider.id)
              .map((agent) => agent.name),
          ]),
        );
      },
      get providerAccountUsers() {
        return Object.fromEntries(
          (agentStatus().providers ?? []).map((provider) => [
            provider.id,
            Object.fromEntries(
              (provider.accounts ?? []).map((account) => [
                account.id,
                agentList()
                  .filter(
                    (agent) => agent.provider === provider.id && isAgentAccount(agent.providerAccountId, account.id),
                  )
                  .map((agent) => agent.name),
              ]),
            ),
          ]),
        );
      },
      get accountActions() {
        return providerAccounts();
      },
      get usage() {
        return usageRows();
      },
      onRestartProvider: restartProvider,
      onCancelProviderRestart: cancelProviderRestart,
      onChooseInstalledCli: chooseInstalledCli,
      get providerDetection() {
        return detectionOf()?.detection();
      },
      get detectedProviderApi() {
        return detectionOf()?.api;
      },
      get takenAgentIds() {
        return detectionOf().takenAgentIds();
      },
      customAgents,
      acpRegistry: serverCanAdminister(server) ? registryFor(server) : undefined,
      get detectionSettings() {
        return detectionOf()?.settingsValue() ?? undefined;
      },
      get onDetectionSettingsChange() {
        return detectionOf()?.setSettings;
      },
      get detectionSettingsError() {
        return detectionOf()?.settingsError() ?? null;
      },
      get onShown() {
        const store = detectionOf();
        if (!store) return undefined;
        return () => void store.scan();
      },
    };
  };

  const switchToManageProviders = (server: ServerSummary) => {
    setServerSettingsOpen(false);
    void selectServer(server.id).then(
      (selected) => {
        if (selected) openServerSettings(server.id, null, "providers");
      },
      (error: unknown) => {
        const text = currentText();
        actionToast.error(text.t("server.select.failedTitle"), {
          ...{
            description: text.errorMessage(error, text.t("server.select.failedDescription")),
          },
        });
        openServerSettings(server.id, null, "providers");
      },
    );
  };

  const storageOptions = (server: ServerSummary): Omit<ServerStorageOptions, "canManage"> => ({
    hostName:
      platform.appInfo()?.platform === "darwin"
        ? currentText().t("app.host.thisMac")
        : currentText().t("app.host.thisComputer"),
    onOpenAgent: (agentId) => openOnServer(server, agentId, () => selectAgent(agentId)),
    onShowMessage: (agentId, messageId) =>
      openOnServer(server, agentId, () => selectGlobalSearchMessage(agentId, messageId)),
  });

  return (
    <Show when={serverSettingsTarget()}>
      {(server) => (
        <ServerSettingsOverlay
          open={serverSettingsOpen() && windowPage.settingsPlacement("server") !== undefined}
          page={windowPage.settingsPlacement("server")}
          sectionQuery={windowPage.serverSettingsQuery()}
          openFirstSectionRequest={windowPage.openFirstServerSectionRequest()}
          onFirstSectionOpened={() => windowPage.setServerSettingsQuery("")}
          onOpenMarketplaceApps={
            server().id === activeServer()?.id
              ? () => {
                  windowPage.setServerSettingsQuery("");
                  setPendingPluginConnect(false);
                  setPendingPluginSlug(null);
                  setSkillsMarketplaceOpen(true);
                }
              : undefined
          }
          restoreFocusTarget={serverSettingsRestoreTarget()}
          platform={platform.appInfo()?.platform ?? "darwin"}
          server={server()}
          storage={storageOptions(server())}
          providers={providerSettings(server())}
          onSwitchToManageProviders={
            !server().active && serverCanAdminister(server()) ? () => switchToManageProviders(server()) : undefined
          }
          hostTimezone={{}}
          hostTurnLimits={{}}
          hostPersonality={{}}
          hostMemoryLimit={{}}
          memoryReview={{}}
          skillLearning={{}}
          browsingMemory={{}}
          hostPromptCacheTtl={{}}
          claudeUserSetup={{}}
          claudeCompactWindow={{}}
          providerEnvironment={{}}
          hostModelVisibility={{}}
          agentDefaults={{ listAgents: () => appPort().agent.listAgents(server().id) }}
          initialSection={serverSettingsSection()}
          initialSectionRequest={serverSettingsOpenRequest()}
          onSectionChange={setServerSettingsShownSection}
          agentImport={{
            onOpenAgent: (agentId) => openOnServer(server(), agentId, () => selectAgent(agentId)),
            onClose: () => setServerSettingsOpen(false),
          }}
          instanceTransfer={{
            onSignIn: (provider) => void connection.connect(provider),
            history: true,
            fullCopy: true,
          }}
          routineFeed={{ api: appPort().routineFeed, listAgents: () => appPort().agent.listAgents(server().id) }}
          browserProfiles={
            serverCanAdminister(server())
              ? { store: browserProfiles(), listAgents: () => appPort().agent.listAgents(server().id) }
              : undefined
          }
          vault={vault()}
          crm={desktopCrmHost(server().id)}
        />
      )}
    </Show>
  );
}

function AppSettings(props: AccountProps) {
  const windowPage = useWindowPage();
  const platform = usePlatform();
  const auth = useAuth();
  const updates = useUpdates();
  const whatsNew = useWhatsNew();
  const { servers, activeServer, setServerNotificationLevel } = useServers();
  const { agentStatus, agentList, userHiddenAgentIds } = useAgents();
  const { sidebarLayout, pinnedSidebarItems } = useSidebar();
  const { openServerSettings } = useServerSettings();
  const agentDockSettings = createMemo(() => {
    const server = activeServer();
    return {
      server: server ? { id: server.id, name: server.name } : null,
      agents: sidebarAgentOrder(agentList(), {
        layout: sidebarLayout(),
        pinnedItems: pinnedSidebarItems(),
        hiddenAgentIds: userHiddenAgentIds(),
      }),
      hiddenAgentIds: userHiddenAgentIds(),
    };
  });
  const codexLiveAccess = () => (activeServer() !== undefined ? codexLiveAccessOf(agentStatus().providers) : undefined);
  const { providerAccounts } = useProviders();
  const liveVoiceAccount = () => {
    const choose = providerAccounts()?.setLiveVoiceAccount;
    const codex = agentStatus().providers?.find((row) => row.id === "codex");
    if (!choose || !codex?.accounts) return undefined;
    return {
      accounts: codex.accounts,
      accountId: codex.liveVoiceAccount ?? null,
      defaultUsesKey: codex.apiKeyInUse === true,
      choose,
    };
  };
  const {
    appSettingsOpen,
    notificationFocusRequest,
    setAppSettingsOpen,
    appSettingsTab,
    generalSettings,
    builtInDisplayGeometry,
    updateGeneralSettings,
    appSettingsRestoreTarget,
    sendTestNotification,
    openNotificationSettings,
    preferencesLoadFailed,
    reloadPreferences,
  } = useSettings();
  return (
    <Loading>
      <SettingsModal
        open={appSettingsOpen() && windowPage.settingsPlacement("personal") !== undefined}
        page={windowPage.settingsPlacement("personal")}
        value={generalSettings()}
        onValueChange={updateGeneralSettings}
        preferencesLoadFailed={preferencesLoadFailed()}
        onRetryPreferencesLoad={reloadPreferences}
        appInfo={platform.appInfo()}
        chatWindow={platform.chatWindow !== null}
        builtInDisplayGeometry={builtInDisplayGeometry()}
        servers={servers()}
        agentDock={agentDockSettings()}
        updateStatus={updates.status()}
        onUpdateAction={updates.runAction}
        onOpenWhatsNew={
          whatsNew.state.version
            ? () => {
                setAppSettingsOpen(false);
                whatsNew.reopen();
              }
            : undefined
        }
        onCancelScheduledRestart={updates.cancelScheduledRestart}
        onRestartWhenIdle={updates.restartWhenIdle}
        onCancelIdleRestart={updates.cancelIdleRestart}
        onRestartNow={updates.restartNow}
        account={props.account()}
        onUpdateAccountName={auth.updateOwnerName}
        onUpdateAccountAvatar={auth.updateOwnerAvatar}
        onSetChatColor={auth.setChatColor}
        codexLiveAccess={codexLiveAccess()}
        liveVoiceAccount={liveVoiceAccount()}
        onConnectCodex={() => {
          setAppSettingsOpen(false);
          openServerSettings(LOCAL_SERVER_ID, null, "providers");
        }}
        onTestNotification={sendTestNotification}
        onOpenNotificationSettings={openNotificationSettings}
        onSetServerNotificationLevel={setServerNotificationLevel}
        notificationFocusRequest={notificationFocusRequest()}
        restoreFocusTarget={appSettingsRestoreTarget()}
        openTab={appSettingsTab()}
        onOpenAgentsAndData={() => openServerSettings(LOCAL_SERVER_ID, appSettingsRestoreTarget())}
      />
    </Loading>
  );
}

function GlobalMessageSearch() {
  const { agentList, userHiddenAgentIds } = useAgents();
  const { sidebarLayout, pinnedSidebarItems } = useSidebar();
  const agents = createMemo(() =>
    sidebarAgentOrder(agentList(), {
      layout: sidebarLayout(),
      pinnedItems: pinnedSidebarItems(),
      hiddenAgentIds: userHiddenAgentIds(),
    }),
  );
  const { globalSearchOpen, searchGlobalMessages, setGlobalSearchVisibility, selectAgent, selectGlobalSearchMessage } =
    useNavigation();
  const sources = useGlobalSearchSources(globalSearchOpen);

  return (
    <GlobalSearchOverlay
      open={globalSearchOpen()}
      agents={agents()}
      channels={sources.channels()}
      routines={sources.routines()}
      routinesLoading={sources.routinesLoading()}
      actions={sources.actions()}
      onSearchMessages={searchGlobalMessages}
      onSearchFiles={sources.searchFiles()}
      onOpenChange={setGlobalSearchVisibility}
      onSelectAgent={selectAgent}
      onSelectChannel={sources.openChannel}
      onSelectMessage={selectGlobalSearchMessage}
      onSelectRoutine={sources.selectRoutine}
    />
  );
}
