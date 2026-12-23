import { isKeyOnlyProvider, type ManagedProviderId, pasteCodeSignInSupported } from "@marion/contracts/agent-providers";
import { providerCliSource } from "@marion/contracts/cli-version";
import {
  type AgentProviderId,
  type AgentStatus,
  agentProviderDescriptor,
  type CustomProviderSummary,
  isManagedRuntimeProvider,
  LOCAL_SERVER_ID,
  type ProviderRuntimeDownload,
  type ProviderRuntimeStatus,
} from "@marion/contracts/ipc";
import { toast } from "@marion/ui";
import type { ProviderAccountActions } from "@marion/ui/components/provider-accounts";
import { currentText } from "@marion/ui/text";
import { createMemo, createSignal, flush, untrack } from "solid-js";
import { appPort } from "./app-port";
import { useAuth } from "./features/account/account-context";
import { useAgents } from "./features/agents/agents-context";
import { useCustomProviders } from "./features/custom-providers/custom-providers-context";
import { activatedByUser, confirmBrowserSignIn, permissionGate } from "./features/permissions/permission-gate";
import { createProviderConnection } from "./features/provider-updates/provider-connection";
import { createProviderRuntimeStore } from "./features/provider-updates/provider-runtime-store";
import { useServers } from "./features/servers/servers-context";
import { providerKeyApi } from "./features/settings/provider-key-api";
import { usePlatform } from "./platform";
import { moveLegacyOpenCodeVisibility } from "./provider-visibility";
import { providersPort } from "./providers-port";
import { createSimpleContext } from "./simple-context";

const Providers = createSimpleContext({
  name: "Providers",
  init: () => {
    const { agentStatus, setAgentStatus } = useAgents();
    const { activeServer, activeServerId } = useServers();
    const serverId = untrack(activeServerId);
    const onThisComputer = serverId === LOCAL_SERVER_ID;
    const auth = useAuth();
    const { appInfo } = usePlatform();
    const [refreshingProviders, setRefreshingProviders] = createSignal(false);
    function systemCliVersion(provider: AgentProviderId, runtime: ProviderRuntimeStatus): string | null {
      const row = agentStatus().providers?.find((candidate) => candidate.id === provider);
      return row && providerCliSource(row, runtime) === "system" && !row.cliIncomplete ? row.version : null;
    }
    const providerAdmin = () => providersPort().providerAdmin;
    const runtimes = createProviderRuntimeStore(
      createMemo(() => providersPort().providerRuntimes),
      { systemCliVersion },
    );
    const providerKeys = createMemo(() => ({
      ...providerKeyApi,
      readsClaudeKey: true,
      readsCodexKey: true,
      setProviderApiKey: async (input: { provider: AgentProviderId; key: string }) => {
        const result = await providerKeyApi.setProviderApiKey(input);
        if (isKeyOnlyProvider(input.provider)) runtimes.refreshProviderRuntimes();
        return result;
      },
    }));
    const localCustomProviders = useCustomProviders();
    function activeCustomProviders(): CustomProviderSummary[] | undefined {
      return localCustomProviders.customProviders();
    }
    function applyAgentStatus(status: AgentStatus): void {
      setAgentStatus(status);
    }

    function openProviderInstallGuide(provider: AgentProviderId): Promise<void> {
      const descriptor = agentProviderDescriptor(provider);
      if (descriptor.installGuideLink === null) {
        return Promise.reject(new Error(currentText().t("app.provider.included", { name: descriptor.displayName })));
      }
      return appPort().openExternal(descriptor.installGuideLink);
    }

    function confirmSignIn(provider: AgentProviderId): Promise<boolean> {
      return confirmBrowserSignIn(permissionGate, {
        providerId: provider,
        providerName: agentProviderDescriptor(provider).displayName,
        userActivated: activatedByUser(),
      });
    }

    async function connectProvider(provider: AgentProviderId): Promise<void> {
      if (!(await confirmSignIn(provider))) return;
      return startBrowserSignIn(() => providersPort().connectProvider(provider));
    }

    async function connectProviderInMainlandChina(provider: AgentProviderId): Promise<void> {
      if (!(await confirmSignIn(provider))) return;
      return startBrowserSignIn(() => providersPort().connectProviderInMainlandChina(provider));
    }

    async function startBrowserSignIn(start: () => Promise<AgentStatus>): Promise<void> {
      const status = await start();
      flush(() => applyAgentStatus(status));
    }

    async function cancelProviderSignIn(provider: AgentProviderId): Promise<void> {
      const status = await providersPort().cancelProviderSignIn(provider);
      flush(() => applyAgentStatus(status));
    }

    async function refreshAgentProviders(options = { automatic: false }): Promise<void> {
      if (refreshingProviders() || agentStatus().phase === "starting" || agentStatus().phase === "restarting") {
        return;
      }
      setRefreshingProviders(true);
      try {
        const status = await providersPort().refreshAgentProviders(options);
        flush(() => applyAgentStatus(status));
      } finally {
        flush(() => setRefreshingProviders(false));
      }
    }

    async function setProviderOn(provider: AgentProviderId, on: boolean): Promise<void> {
      const server = activeServer();
      if (server === undefined) return;
      const status = await providersPort().setProviderOn({ provider, on });
      if (activeServer()?.id !== server.id) return;
      flush(() => applyAgentStatus(status));
      auth.invalidateAccountUsage();
    }

    async function setProviderHidden(provider: AgentProviderId, hidden: boolean): Promise<void> {
      const server = activeServer();
      if (server === undefined) return;
      const status = await providersPort().setProviderHidden({ provider, hidden });
      if (activeServer()?.id !== server.id) return;
      flush(() => applyAgentStatus(status));
      auth.invalidateAccountUsage();
    }

    void moveLegacyOpenCodeVisibility(async (hidden) => {
      const status = await providersPort().setProviderHidden({ provider: "opencode", hidden, firstChoiceOnly: true });
      if (untrack(activeServer)?.id === LOCAL_SERVER_ID) flush(() => applyAgentStatus(status));
    }).catch(() => undefined);

    async function measureProviderDownload(provider: AgentProviderId): Promise<ProviderRuntimeDownload> {
      if (activeServer() === undefined || !isManagedRuntimeProvider(provider)) return { bytes: 0, versions: 0 };
      return await providersPort().providerRuntimes.measureDownload(provider);
    }

    async function removeProviderDownload(provider: AgentProviderId): Promise<void> {
      const server = activeServer();
      if (server === undefined || !isManagedRuntimeProvider(provider)) return;
      const snapshot = await providersPort().providerRuntimes.removeDownload(provider);
      if (activeServer()?.id === server.id) flush(() => runtimes.applyProviderRuntimeSnapshot(snapshot));
    }

    const providerAccounts = createMemo<ProviderAccountActions | undefined>(() => {
      if (activeServer() === undefined) return undefined;
      const apply = async (request: Promise<AgentStatus>) => {
        const serverId = activeServer()?.id;
        const status = await request;
        if (activeServer()?.id === serverId) flush(() => applyAgentStatus(status));
      };
      return {
        connect: async (provider, accountId) => {
          if (!onThisComputer) return connection.connectAccountWithCode(provider, accountId);
          await providersPort().connectProviderAccount({ provider, accountId });
        },
        connectWithCode: async (provider, accountId) => connection.connectAccountWithCode(provider, accountId),
        pasteCodeSignIn: !onThisComputer || pasteCodeSignInSupported(appInfo()?.platform ?? ""),
        connectKey: (provider, accountId, key) =>
          apply(providersPort().connectProviderAccountKey({ provider, accountId, key })),
        cancel: async (provider, accountId) => {
          await providersPort().cancelProviderAccountSignIn({ provider, accountId });
        },
        rename: (provider, accountId, label) =>
          apply(providersPort().renameProviderAccount({ provider, accountId, label })),
        remove: (provider, accountId) => apply(providersPort().removeProviderAccount({ provider, accountId })),
        usageResets: (provider) => providersPort().providerUsageResets(provider),
        resetUsage: (provider, accountId) => providersPort().resetProviderUsage({ provider, accountId }),
        signOut: (provider) => apply(providersPort().signOutProvider(provider)),
        setPool: (provider, enabled, leftOut, strategy) =>
          apply(
            providersPort().setProviderAccountPool({
              provider,
              enabled,
              leftOut: [...leftOut],
              ...(strategy ? { strategy } : {}),
            }),
          ),
        poolStrategy: true,
        setLiveVoiceAccount: (accountId) => apply(providersPort().setLiveVoiceAccount({ accountId })),
        local: true,
      };
    });

    async function restartProvider(provider: AgentProviderId): Promise<void> {
      await changeProviderRestart(provider, providersPort().restartProvider);
    }

    async function cancelProviderRestart(provider: AgentProviderId): Promise<void> {
      await changeProviderRestart(provider, providersPort().cancelProviderRestart);
    }

    async function chooseInstalledCli(provider: ManagedProviderId, installed: boolean): Promise<void> {
      await changeProviderRestart(provider, () => providersPort().chooseInstalledCli({ provider, installed }));
    }

    async function changeProviderRestart(
      provider: AgentProviderId,
      request: (provider: AgentProviderId) => Promise<AgentStatus>,
    ): Promise<void> {
      try {
        const status = await request(provider);
        flush(() => applyAgentStatus(status));
      } catch (error) {
        const { t, errorMessage } = currentText();
        const title = t("app.provider.restartFailed", { name: agentProviderDescriptor(provider).displayName });
        toast.error(title, {
          ...{ description: errorMessage(error, title) },
        });
      }
    }

    function accountCode(serverId: string) {
      const refresh = () => Promise.resolve();
      return {
        start: async (provider: AgentProviderId, accountId: string | null) => {
          const started = await providerAdmin().startAccountCodeLogin({ provider, accountId }, serverId);
          void refresh();
          return started;
        },
        submit: (provider: AgentProviderId, accountId: string, code: string) =>
          providerAdmin().submitAccountCodeLogin({ provider, accountId, code }, serverId),
        status: async (provider: AgentProviderId, accountId: string) => {
          const status = await providerAdmin().accountCodeLoginStatus({ provider, accountId }, serverId);
          if (status.result) await refresh();
          return status;
        },
        cancel: async (provider: AgentProviderId, accountId: string) => {
          await providerAdmin().cancelAccountCodeLogin({ provider, accountId }, serverId);
          await refresh();
        },
      };
    }

    const connection = createProviderConnection({
      agentStatus,
      applyStatus: applyAgentStatus,
      target: () => ({
        start: (provider) => providersPort().startProviderCodeLogin(provider),
        submit: (provider, code) => providerAdmin().submitCodeLogin({ provider, code }, serverId),
        cancel: (provider) => providersPort().cancelProviderCodeLogin(provider),
        pasteAddress: (provider, address) => providerAdmin().pasteRelaySignIn({ provider, address }, serverId),
        accountCode: accountCode(serverId),
      }),
      place: () => (onThisComputer ? { kind: "computer", platform: appInfo()?.platform } : { kind: "other-computer" }),
      connectInBrowser: connectProvider,
      connectInMainlandChina: connectProviderInMainlandChina,
      openVerificationUrl: (url) => void appPort().openUrl(url),
    });

    return {
      ...runtimes,
      providerKeys,
      activeCustomProviders,
      refreshingProviders,
      applyAgentStatus,
      connectProvider,
      cancelProviderSignIn,
      connection,
      openProviderInstallGuide,
      refreshAgentProviders,
      setProviderOn,
      setProviderHidden,
      measureProviderDownload,
      removeProviderDownload,
      providerAccounts,
      restartProvider,
      cancelProviderRestart,
      chooseInstalledCli,
    };
  },
});

export const ProvidersProvider = Providers.provider;
export const useProviders = Providers.use;
