import {
  isKeyOnlyProvider,
  type ManagedProviderId,
  pasteCodeSignInSupported,
} from "@openbot/contracts/agent-providers";
import { providerCliSource } from "@openbot/contracts/cli-version";
import {
  type AgentProviderId,
  type AgentStatus,
  agentProviderDescriptor,
  type CustomProviderSummary,
  isManagedRuntimeProvider,
  LOCAL_SERVER_ID,
  type ProviderRuntimeDownload,
  type ProviderRuntimeStatus,
} from "@openbot/contracts/ipc";
import { CLAUDE_API_KEY_CAPABILITY } from "@openbot/contracts/team-protocol/claude-api-key-v1";
import { CODEX_API_KEY_CAPABILITY } from "@openbot/contracts/team-protocol/codex-api-key-v1";
import { CUSTOM_PROVIDER_EDIT_CAPABILITY } from "@openbot/contracts/team-protocol/custom-provider-edit-v1";
import { classifyFailure } from "@openbot/telemetry";
import { toast } from "@openbot/ui";
import type { ProviderAccountActions } from "@openbot/ui/components/provider-accounts";
import { currentText } from "@openbot/ui/text";
import { createEffect, createMemo, createSignal, flush, onSettled } from "solid-js";
import { type DesktopAnalyticsProperties, desktopAnalytics } from "./analytics";
import { appPort } from "./app-port";
import { useAgents } from "./features/agents/agents-context";
import { hostCustomAgentsApi } from "./features/custom-agents/custom-agents-port";
import { createCustomAgentsStore } from "./features/custom-agents/stores/custom-agents-store";
import { useCustomProviders } from "./features/custom-providers/custom-providers-context";
import { hostCustomProvidersApi } from "./features/custom-providers/custom-providers-port";
import { createCustomProvidersStore } from "./features/custom-providers/stores/custom-providers-store";
import { createProviderConnection } from "./features/provider-updates/provider-connection";
import { createProviderRuntimeStore, hostConnection } from "./features/provider-updates/provider-runtime-store";
import { remoteProviderRuntimes } from "./features/provider-updates/remote-provider-runtimes";
import { remoteAdminServer, serverSupportsCapability } from "./features/servers/server-capabilities";
import { useServers } from "./features/servers/servers-context";
import { hostProviderKeyApi, providerKeyApi } from "./features/settings/provider-key-api";
import { usePlatform } from "./platform";
import { providersPort } from "./providers-port";
import { createSimpleContext } from "./simple-context";

type ProviderConnectMethod = Extract<DesktopAnalyticsProperties<"provider_action">["method"], "browser" | "code">;

const Providers = createSimpleContext({
  name: "Providers",
  init: () => {
    const { agentStatus, setAgentStatus } = useAgents();
    const { activeServer } = useServers();
    const { appInfo } = usePlatform();
    const [refreshingProviders, setRefreshingProviders] = createSignal(false);
    function systemCliVersion(provider: AgentProviderId, runtime: ProviderRuntimeStatus): string | null {
      const row = agentStatus().providers?.find((candidate) => candidate.id === provider);
      return row && providerCliSource(row, runtime) === "system" && !row.cliIncomplete ? row.version : null;
    }
    const providerAdminServerId = createMemo(() => remoteAdminServer(activeServer(), "providers-v1")?.id);
    const providerAdmin = () => providersPort().providerAdmin;
    const runtimes = createProviderRuntimeStore(
      createMemo(() => {
        const serverId = providerAdminServerId();
        return serverId ? remoteProviderRuntimes(providerAdmin, serverId) : providersPort().providerRuntimes;
      }),
      {
        systemCliVersion,
        isLocalServer: () => activeServer()?.kind === "local",
        managesRuntimes: () => activeServer()?.kind === "local" || providerAdminServerId() !== undefined,
        hostConnection: () => hostConnection(activeServer()),
      },
    );
    const hostReadsClaudeKey = createMemo(() => serverSupportsCapability(activeServer(), CLAUDE_API_KEY_CAPABILITY));
    const hostReadsCodexKey = createMemo(() => serverSupportsCapability(activeServer(), CODEX_API_KEY_CAPABILITY));
    const providerKeys = createMemo(() => {
      const serverId = providerAdminServerId();
      const api = serverId ? hostProviderKeyApi(providerAdmin, serverId) : providerKeyApi;
      return {
        ...api,
        readsClaudeKey: !serverId || hostReadsClaudeKey(),
        readsCodexKey: !serverId || hostReadsCodexKey(),
        setProviderApiKey: async (input: { provider: AgentProviderId; key: string }) => {
          const analytics = desktopAnalytics.scope();
          const tracked = { provider: input.provider, action: "api_key_saved", method: "api_key" } as const;
          try {
            const result = await api.setProviderApiKey(input);
            analytics.track("provider_action", { ...tracked, result: "succeeded" });
            if (isKeyOnlyProvider(input.provider)) runtimes.refreshProviderRuntimes();
            return result;
          } catch (error) {
            analytics.track("provider_action", { ...tracked, result: "failed", failure_code: "update_failed" });
            throw error;
          }
        },
      };
    });
    const hostCustomProviders = createCustomProvidersStore(() => {
      const serverId = providerAdminServerId();
      return serverId ? hostCustomProvidersApi(providerAdmin, serverId) : undefined;
    });
    const customAgentsServerId = createMemo(() => remoteAdminServer(activeServer(), "custom-agents-v1")?.id);
    const hostCustomAgents = createCustomAgentsStore(() => {
      const serverId = customAgentsServerId();
      return serverId ? hostCustomAgentsApi(serverId) : undefined;
    });
    createEffect(customAgentsServerId, (serverId) => {
      hostCustomAgents.resetCustomAgents();
      if (serverId) void hostCustomAgents.refreshCustomAgents().catch(() => undefined);
    });
    const localCustomProviders = useCustomProviders();
    function activeCustomProviders(): CustomProviderSummary[] | undefined {
      if (activeServer()?.kind === "local") return localCustomProviders.customProviders();
      if (providerAdminServerId()) return hostCustomProviders.customProviders();
      return undefined;
    }
    const hostEditsCustomProviders = createMemo(() =>
      serverSupportsCapability(activeServer(), CUSTOM_PROVIDER_EDIT_CAPABILITY),
    );
    createEffect(
      () => {
        const serverId = providerAdminServerId();
        return serverId ? `${serverId}:${hostEditsCustomProviders()}` : undefined;
      },
      (key) => {
        if (key) void hostCustomProviders.refreshCustomProviders().catch(() => undefined);
      },
    );
    const pendingProviderConnections = new Map<
      AgentProviderId,
      { analytics: ReturnType<typeof desktopAnalytics.scope>; method: ProviderConnectMethod }
    >();
    function applyAgentStatus(status: AgentStatus): void {
      for (const provider of status.providers ?? []) {
        const { analytics, method } = pendingProviderConnections.get(provider.id) ?? {};
        if (!analytics) continue;
        if (provider.state === "available") {
          pendingProviderConnections.delete(provider.id);
          analytics.track("provider_action", {
            provider: provider.id,
            action: "connect_completed",
            result: "succeeded",
            ...(method ? { method } : {}),
          });
        } else if (provider.state === "error") {
          pendingProviderConnections.delete(provider.id);
          analytics.track("provider_action", {
            provider: provider.id,
            action: "connect_completed",
            result: "failed",
            failure_code: "connect_failed",
            ...(method ? { method } : {}),
          });
        }
      }
      setAgentStatus(status);
    }

    function openProviderInstallGuide(provider: AgentProviderId): Promise<void> {
      const descriptor = agentProviderDescriptor(provider);
      if (descriptor.installGuideLink === null) {
        return Promise.reject(new Error(currentText().t("app.provider.included", { name: descriptor.displayName })));
      }
      return appPort().openExternal(descriptor.installGuideLink);
    }

    function connectProvider(provider: AgentProviderId): Promise<void> {
      return startBrowserSignIn(provider, () => providersPort().connectProvider(provider));
    }

    function connectProviderInMainlandChina(provider: AgentProviderId): Promise<void> {
      return startBrowserSignIn(provider, () => providersPort().connectProviderInMainlandChina(provider));
    }

    async function startBrowserSignIn(provider: AgentProviderId, start: () => Promise<AgentStatus>): Promise<void> {
      const analytics = beginProviderConnection(provider, "browser");
      try {
        const status = await start();
        flush(() => applyAgentStatus(status));
      } catch (error) {
        endFailedProviderConnection(provider, analytics, "browser");
        throw error;
      }
    }

    async function cancelProviderSignIn(provider: AgentProviderId): Promise<void> {
      dropProviderConnection(provider);
      const status = await providersPort().cancelProviderSignIn(provider);
      flush(() => applyAgentStatus(status));
    }

    function beginProviderConnection(provider: AgentProviderId, method: ProviderConnectMethod) {
      const analytics = desktopAnalytics.scope();
      pendingProviderConnections.set(provider, { analytics, method });
      analytics.track("provider_action", {
        provider,
        action: "connect_started",
        result: "succeeded",
        method,
      });
      return analytics;
    }

    function dropProviderConnection(provider: AgentProviderId): void {
      const pending = pendingProviderConnections.get(provider);
      if (!pending) return;
      pendingProviderConnections.delete(provider);
      pending.analytics.track("provider_action", {
        provider,
        action: "sign_in_cancelled",
        result: "cancelled",
        method: pending.method,
      });
    }

    function endFailedProviderConnection(
      provider: AgentProviderId,
      analytics: ReturnType<typeof desktopAnalytics.scope>,
      method: ProviderConnectMethod,
    ): void {
      pendingProviderConnections.delete(provider);
      analytics.track("provider_action", {
        provider,
        action: "connect_completed",
        result: "failed",
        failure_code: "connect_failed",
        method,
      });
    }

    async function refreshAgentProviders(options = { automatic: false }): Promise<void> {
      if (refreshingProviders() || agentStatus().phase === "starting" || agentStatus().phase === "restarting") {
        return;
      }
      const analytics = desktopAnalytics.scope();
      setRefreshingProviders(true);
      try {
        const status = await providersPort().refreshAgentProviders(options);
        flush(() => applyAgentStatus(status));
        analytics.track("provider_action", { action: "refresh", result: "succeeded" });
      } catch (error) {
        analytics.track("provider_action", {
          action: "refresh",
          result: "failed",
          failure_code: "refresh_failed",
        });
        throw error;
      } finally {
        flush(() => setRefreshingProviders(false));
      }
    }

    async function setProviderOn(provider: AgentProviderId, on: boolean): Promise<void> {
      const server = activeServer();
      if (server?.kind !== "local") return;
      const status = await providersPort().setProviderOn({ provider, on });
      if (activeServer()?.id === server.id) flush(() => applyAgentStatus(status));
    }

    async function measureProviderDownload(provider: AgentProviderId): Promise<ProviderRuntimeDownload> {
      if (activeServer()?.kind !== "local" || !isManagedRuntimeProvider(provider)) return { bytes: 0, versions: 0 };
      return await providersPort().providerRuntimes.measureDownload(provider);
    }

    async function removeProviderDownload(provider: AgentProviderId): Promise<void> {
      const server = activeServer();
      if (server?.kind !== "local" || !isManagedRuntimeProvider(provider)) return;
      const snapshot = await providersPort().providerRuntimes.removeDownload(provider);
      if (activeServer()?.id === server.id) flush(() => runtimes.applyProviderRuntimeSnapshot(snapshot));
    }

    const providerAccounts = createMemo<ProviderAccountActions | undefined>(() => {
      if (activeServer()?.kind !== "local") return undefined;
      const apply = async (request: Promise<AgentStatus>) => {
        const serverId = activeServer()?.id;
        const status = await request;
        if (activeServer()?.id === serverId) flush(() => applyAgentStatus(status));
      };
      return {
        connect: async (provider, accountId) => {
          await providersPort().connectProviderAccount({ provider, accountId });
        },
        connectWithCode: async (provider, accountId) => connection.connectAccountWithCode(provider, accountId),
        pasteCodeSignIn: pasteCodeSignInSupported(appInfo()?.platform ?? ""),
        windowsCodeSignIn: appInfo()?.platform === "win32",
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
          report: { operation: "provider", source: "system", cause_code: classifyFailure(error) },
        });
      }
    }

    onSettled(() => {
      return () => {
        pendingProviderConnections.clear();
      };
    });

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
        submit: (provider, code) => providerAdmin().submitCodeLogin({ provider, code }, LOCAL_SERVER_ID),
        cancel: (provider) => providersPort().cancelProviderCodeLogin(provider),
        pasteAddress: (provider, address) => providerAdmin().pasteRelaySignIn({ provider, address }, LOCAL_SERVER_ID),
        accountCode: accountCode(LOCAL_SERVER_ID),
      }),
      place: () => ({ kind: "computer", platform: appInfo()?.platform }),
      connectInBrowser: connectProvider,
      connectInMainlandChina: connectProviderInMainlandChina,
      openVerificationUrl: (url) => void appPort().openUrl(url),
      analytics: {
        begin: (provider) => {
          const analytics = beginProviderConnection(provider, "code");
          return () => endFailedProviderConnection(provider, analytics, "code");
        },
        drop: dropProviderConnection,
      },
    });

    return {
      ...runtimes,
      providerAdminServerId,
      providerKeys,
      hostCustomProviders,
      customAgentsServerId,
      hostCustomAgents,
      activeCustomProviders,
      refreshingProviders,
      applyAgentStatus,
      connectProvider,
      cancelProviderSignIn,
      connection,
      openProviderInstallGuide,
      refreshAgentProviders,
      setProviderOn,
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
