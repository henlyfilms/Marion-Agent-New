import { createRemoteConnectionRecovery, type RemoteRecoveryStatus } from "@openbot/team-client/remote-recovery";
import { currentText } from "@openbot/ui/text";
import type { UserErrorDetails } from "@openbot/user-errors";
import {
  createEffect,
  createMemo,
  createSignal,
  createStore,
  flush,
  getOwner,
  isDisposed,
  onSettled,
  untrack,
} from "solid-js";
import { matchesShortcut } from "../../keyboard-shortcut-preference";
import { useNavigation } from "../../navigation";
import { createSimpleContext } from "../../simple-context";
import { useAuth } from "../account/account-context";
import { useAgentThreads } from "../agent-threads/agent-threads-context";
import { useAgents } from "../agents/agents-context";
import { useBrowserTabs } from "../browser/browser-context";
import { useChannels } from "../channels/channels-context";
import { useConversation } from "../conversation/conversation-context";
import { useSetup } from "../onboarding/onboarding-context";
import { useSidebar } from "../sidebar/sidebar-context";
import { keepCachedWorkflows } from "../workflows/workflow-cache";
import { useServerSwitch } from "./server-switch";
import { useServers } from "./servers-context";
import { serversPort } from "./servers-port";

const ServerScope = createSimpleContext({
  name: "Server scope",
  init: () => {
    const { owner: profile } = useAuth();
    const { setupState } = useSetup();
    const { servers, activeServerId, initialServersReady, serversLoaded } = useServers();
    const {
      pendingAgentSelection,
      setPendingAgentSelection,
      pendingChannelSelection,
      setPendingChannelSelection,
      pendingThreadSelection,
      setPendingThreadSelection,
    } = useServerSwitch();
    const agentThreads = useAgentThreads();
    const channels = useChannels();
    const {
      setModelOptions,
      activeAgent,
      setAgentStatus,
      applyStoredAgents,
      applyUserHiddenAgents,
      applyOwnAgentLevels,
      ownAgentLevelsApplied,
    } = useAgents();
    const {
      setBrowserControlState,
      supportsBrowser,
      loadDisplayState: loadBrowserDisplayState,
      loadControlState: loadBrowserControlState,
      beginBrowserLoad,
    } = useBrowserTabs();
    const {
      setSidebarLayout,
      loadLayout: loadSidebarLayout,
      reconcileActiveServerPins,
      syncActiveServerPins,
    } = useSidebar();
    const { globalSearchOpen, setGlobalSearchVisibility, selectAgent } = useNavigation();
    const { conversations, clearRecentReplies, requestConversationRead, applyConversationReads, isAgentChatOpen } =
      useConversation();

    const [bootstrapReady, setBootstrapReady] = createSignal(false);
    const [connection, setConnection] = createStore<{
      hasContent: boolean;
      synced: boolean;
      loading: boolean;
      failed: boolean;
      failure: UserErrorDetails | null;
      panelsFailed: boolean;
      panelsLoading: boolean;
      recovery: RemoteRecoveryStatus;
    }>({
      hasContent: false,
      synced: false,
      loading: true,
      failed: false,
      failure: null,
      panelsFailed: false,
      panelsLoading: false,
      recovery: { phase: "connecting", attempt: 0, remainingSeconds: 0 },
    });
    const selectedServer = () => servers().find((candidate) => candidate.id === activeServerId());
    const loaded = () => connection.hasContent && !connection.loading && connection.recovery.phase === "online";
    createEffect(loaded, (ready) => {
      if (ready)
        setConnection((draft) => {
          draft.synced = true;
        });
    });
    const recovery = createRemoteConnectionRecovery(
      loadWorkspace,
      (error) => {
        if (!scopeIsCurrent()) return;
        const text = currentText();
        const failure = text.errorDetails(error, text.t("server.connection.failedDescription"));
        setConnection((draft) => {
          draft.failed = true;
          draft.failure = failure;
          draft.loading = false;
        });
      },
      (status) => {
        if (scopeIsCurrent())
          setConnection((draft) => {
            draft.recovery = status;
          });
      },
    );
    const owner = getOwner();
    const scopeIsCurrent = (): boolean => !(owner && isDisposed(owner));

    const signedInAccount = () => profile()?.id ?? null;
    let loadedAccount: string | null | undefined;

    let loadGeneration = 0;
    async function loadWorkspace(): Promise<void> {
      const generation = ++loadGeneration;
      const serverId = activeServerId();
      const isCurrent = () => scopeIsCurrent() && generation === loadGeneration;
      if (!isCurrent()) return;
      loadedAccount = untrack(signedInAccount);
      setConnection((draft) => {
        draft.failed = false;
        draft.failure = null;
        draft.loading = true;
      });
      void loadPanels();
      const [status, models, agents, reads] = await Promise.all([
        serversPort().agent.getStatus(serverId),
        serversPort().agent.listModels(serverId),
        serversPort().agent.listAgents(serverId),
        serversPort()
          .agent.listConversationReads(serverId)
          .catch(() => null),
      ]);
      if (!isCurrent()) return;
      setAgentStatus(status);
      setModelOptions(models);
      if (reads) applyConversationReads(reads);
      applyStoredAgents(agents);
      reconcileActiveServerPins(agents.map((agent) => agent.id));
      setConnection((draft) => {
        draft.hasContent = true;
        draft.loading = false;
      });
    }

    async function loadPanels() {
      const generation = loadGeneration;
      const server = selectedServer();
      const isCurrent = () => scopeIsCurrent() && generation === loadGeneration;
      setConnection((draft) => {
        draft.panelsFailed = false;
        draft.panelsLoading = true;
      });
      const failed = () => {
        if (isCurrent())
          setConnection((draft) => {
            draft.panelsFailed = true;
          });
      };
      const reads = [
        loadSidebarLayout()
          .then((value) => {
            if (value && isCurrent())
              setSidebarLayout((current) => (value.revision >= current.revision ? value : current));
          })
          .catch(failed),
      ];
      if (server) void syncActiveServerPins().catch(() => undefined);
      if (server) {
        reads.push(
          serversPort()
            .agent.listHiddenAgents(server.id)
            .then((value) => {
              if (isCurrent()) applyUserHiddenAgents(value.agents);
            })
            .catch(failed),
        );
      }
      if (server) {
        const appliedBefore = ownAgentLevelsApplied();
        void serversPort()
          .agent.listAgentNotificationLevels(server.id)
          .then((value) => {
            if (isCurrent() && ownAgentLevelsApplied() === appliedBefore) applyOwnAgentLevels(value);
          })
          .catch(() => undefined);
      }
      if (supportsBrowser()) {
        const applyDisplayState = beginBrowserLoad();
        reads.push(
          loadBrowserDisplayState()
            .then((value) => {
              if (isCurrent()) applyDisplayState(value);
            })
            .catch(failed),
        );
        reads.push(
          loadBrowserControlState()
            .then((value) => {
              if (isCurrent()) setBrowserControlState(value);
            })
            .catch(failed),
        );
      }
      await Promise.all(reads);
      if (isCurrent())
        setConnection((draft) => {
          draft.panelsLoading = false;
        });
    }

    onSettled(() => {
      const handleGlobalSearchShortcut = (event: KeyboardEvent) => {
        if (!matchesShortcut(event, "globalSearch") || profile() === null || setupState()?.completed !== true) {
          return;
        }
        event.preventDefault();
        event.stopImmediatePropagation();
        setGlobalSearchVisibility(!globalSearchOpen());
      };
      window.addEventListener("keydown", handleGlobalSearchShortcut);
      const handleWindowFocus = () => {
        flush(() => {
          clearRecentReplies();
          const agentId = activeAgent()?.id;
          if (agentId && isAgentChatOpen(agentId) && (conversations[agentId]?.read?.unreadCount ?? 0) > 0) {
            requestConversationRead(agentId);
          }
        });
      };
      window.addEventListener("focus", handleWindowFocus);
      const handleNetworkRestored = () => recovery.networkRestored();
      window.addEventListener("online", handleNetworkRestored);

      void initialServersReady.then(() => {
        if (scopeIsCurrent()) setBootstrapReady(true);
      });

      return () => {
        loadGeneration += 1;
        recovery.dispose();
        window.removeEventListener("keydown", handleGlobalSearchShortcut);
        window.removeEventListener("focus", handleWindowFocus);
        window.removeEventListener("online", handleNetworkRestored);
      };
    });

    createEffect(
      createMemo(() => (serversLoaded() ? signedInAccount() : null)),
      (account) => {
        if (account) keepCachedWorkflows(account);
      },
    );

    createEffect(signedInAccount, (account) =>
      untrack(() => {
        if (account && loadedAccount !== undefined && account !== loadedAccount) recovery.refresh();
      }),
    );

    let wasReady = false;
    let readyServerId: ReturnType<typeof activeServerId> | undefined;
    createEffect(
      () => ({ ready: bootstrapReady() && serversLoaded(), id: activeServerId() }),
      ({ ready, id }) => {
        if (!ready) loadGeneration += 1;
        recovery.setActive(ready);
        if (ready && (!wasReady || id !== readyServerId)) recovery.resetBackoff();
        wasReady = ready;
        readyServerId = id;
      },
    );

    createEffect(
      () => pendingAgentSelection(),
      (agentId) => {
        if (!agentId) return;
        setPendingAgentSelection(null);
        selectAgent(agentId);
      },
    );
    createEffect(
      () => pendingThreadSelection(),
      (selection) => {
        if (!selection) return;
        setPendingThreadSelection(null);
        void agentThreads.openConversation(selection.agentId, selection.threadId);
      },
    );
    createEffect(
      () => pendingChannelSelection(),
      (channelId) => {
        if (!channelId) return;
        setPendingChannelSelection(null);
        void channels.open(channelId);
      },
    );

    return { loaded, connection, retryPanels: loadPanels, retry: () => recovery.refresh() };
  },
});

export const ServerScopeProvider = ServerScope.provider;
export const useServerScope = ServerScope.use;
