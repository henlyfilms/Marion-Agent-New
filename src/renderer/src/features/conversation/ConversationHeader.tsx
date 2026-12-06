import { foreignProvider, isKnownAgentProvider } from "@marion/contracts/agent-providers";
import {
  type AgentModelId,
  type AgentProviderRef,
  type AgentReasoningEffort,
  agentNextProviderAccountId,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerDisplayName,
  workspaceAccessEnforced,
} from "@marion/contracts/ipc";
import { Button, PanelRight } from "@marion/ui";
import { reasoningLabel } from "@marion/ui/components/ProviderModelPicker";
import { findModelOption, providerAccountName } from "@marion/ui/components/provider-accounts";
import { AgentAvatar } from "@marion/ui/features/agents/AgentAvatar";
import { ConversationHeader as SharedConversationHeader } from "@marion/ui/features/conversation/ConversationHeader";
import { ThreadHeader } from "@marion/ui/features/conversation/threads/ThreadHeader";
import { DRAFT_THREAD_ID, MAIN_THREAD_ID } from "@marion/ui/features/conversation/threads/thread-types";
import { Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { useLayout } from "../../layout";
import { useCustomProviders } from "../custom-providers/custom-providers-context";
import { useHandsOffEntry } from "../hands-off/hands-off-entry";
import { useConversationViewScope } from "./conversation-scope";

const loadAgentSettingsPanel = () => import("./AgentSettingsPanel");

interface BadgeRuntime {
  provider: AgentProviderRef;
  model: AgentModelId;
  reasoningEffort: AgentReasoningEffort;
  providerAccountId?: string | undefined;
}

import { useText } from "@marion/ui/text";

export function ConversationHeader() {
  const { t } = useText();
  const layout = useLayout();
  const localEndpoints = useCustomProviders();
  const simpleMode = () => layout.uiMode() === "simple";
  const {
    activeRightPanel,
    agentActivity,
    channel,
    fastMode,
    ultrafast,
    fastModeChange,
    builderLocation,
    changeBuilderLocation,
    props,
    runningTurnRuntime,
    selectAndConfirmModel,
    selectAndConfirmReasoning,
    setActiveRightPanel,
    settingsModel,
    settingsProvider,
    settingsReasoning,
    sideThreadOpen,
    sidePanelOpen,
    toggleSidePanel,
    messagePins,
    replyJump,
    moveThreadToPanel,
    startNewThread,
  } = useConversationViewScope();
  const handsOffEntry = useHandsOffEntry();
  const openHandsOff = () => (!channel && props.agent ? () => void handsOffEntry.enter() : undefined);
  const runningThreads = () => props.threads?.running ?? 0;
  const openMainChat = () => {
    const header = props.threads?.header;
    return header && sideThreadOpen() ? () => header.onOpen(MAIN_THREAD_ID) : undefined;
  };
  const titleSelected = () => (props.threads ? !sideThreadOpen() : undefined);
  const viewTaskId = () => (sideThreadOpen() ? (props.threads?.open?.id ?? DRAFT_THREAD_ID) : undefined);
  let pinOpens = 0;
  async function openPin(key: string): Promise<void> {
    const pin = messagePins.pin(key);
    if (!pin) return;
    const open = ++pinOpens;
    const opened =
      pin.taskId === null && !sideThreadOpen()
        ? await replyJump.jumpTo(pin.messageId)
        : ((await props.threads?.onOpenMessage(pin.taskId, pin.messageId)) ?? false);
    if (opened || open !== pinOpens) return;
    actionToast.error(t("chat.pins.missing"));
    messagePins.load();
  }
  const pinnedMessages = () => {
    if (!messagePins.available()) return undefined;
    return {
      pins: messagePins.items(viewTaskId()),
      agents: props.agents,
      onOpenChange: (open: boolean) => {
        if (open) messagePins.load();
      },
      onJump: (key: string) => void openPin(key),
      onUnpin: (key: string) => {
        const pin = messagePins.pin(key);
        if (pin) messagePins.set(pin.taskId ?? undefined, pin.messageId, false);
      },
    };
  };
  const working = () => agentActivity() === "Working";
  const providerName = (provider: AgentProviderRef) =>
    isKnownAgentProvider(provider) ? providerDisplayName(provider) : String(provider);
  const accountId = (runtime: BadgeRuntime) => runtime.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
  const accountName = (runtime: BadgeRuntime) =>
    providerAccountName(
      t,
      props.agentStatus?.providers?.find((status) => status.id === runtime.provider)?.accounts ?? [],
      accountId(runtime),
    );
  const runtimeLabel = (runtime: BadgeRuntime, other: BadgeRuntime) => {
    const parts = [
      findModelOption(props.modelOptions, props.agentStatus?.providers, runtime.provider, runtime.model)?.name ??
        runtime.model,
    ];
    if (runtime.provider !== other.provider) parts.unshift(providerName(runtime.provider));
    else if (accountId(runtime) !== accountId(other)) parts.unshift(accountName(runtime));
    if (runtime.reasoningEffort !== other.reasoningEffort) parts.push(reasoningLabel(runtime.reasoningEffort, t));
    return parts.join(" · ");
  };
  const pendingModel = () => {
    const agent = props.agent;
    if (!agent || !(working() || runningThreads() > 0)) return undefined;
    const running: BadgeRuntime = (working() ? runningTurnRuntime() : null) ?? agent;
    const next: BadgeRuntime = agent.pendingRuntime ?? {
      provider: settingsProvider(),
      model: settingsModel(),
      reasoningEffort: settingsReasoning(),
      providerAccountId: agent.providerAccountId,
    };
    if (
      running.provider === next.provider &&
      running.model === next.model &&
      running.reasoningEffort === next.reasoningEffort &&
      accountId(running) === accountId(next)
    )
      return undefined;
    return { running: runtimeLabel(running, next), next: runtimeLabel(next, running) };
  };
  const toggleSimpleDetails = () => {
    void loadAgentSettingsPanel();
    setActiveRightPanel(activeRightPanel() === "settings" ? "none" : "settings");
  };
  return (
    <Show
      when={simpleMode() && !channel && props.agent}
      fallback={
        <SharedConversationHeader
          agent={props.agent}
          title={channel ? <channel.HeaderTitle onOpenSettings={() => setActiveRightPanel("settings")} /> : undefined}
          onSettingsIntent={() => void loadAgentSettingsPanel()}
          onOpenSettings={() => setActiveRightPanel("settings")}
          builderLocation={
            channel
              ? undefined
              : { value: builderLocation(), onChange: (location) => void changeBuilderLocation(location) }
          }
          onOpenChat={openMainChat()}
          titleSelected={titleSelected()}
          pendingModel={pendingModel()}
          modelPicker={{
            provider: settingsProvider(),
            foreignProvider: props.agent ? foreignProvider(props.agent.provider) : undefined,
            value: settingsModel(),
            reasoningEffort: settingsReasoning(),
            modelOptions: props.modelOptions,
            agentStatus: props.agentStatus,
            runtimeStatuses: props.providerRuntimeStatuses,
            customProviders: props.customProviders,
            customAgents: props.customAgents,
            onDownloadProvider: props.onDownloadProvider,
            onCancelProviderDownload: props.onCancelProviderDownload,
            onConnectProvider: props.onConnectProvider,
            canConnectProvider: props.canConnectProvider,
            onManageProviders: props.onManageProviders,
            onOpen: localEndpoints.refreshLocalModels,
            disabledReason: t("conversation.header.modelsUnavailable"),
            accountChoice: true,
            providerAccountId: props.agent ? agentNextProviderAccountId(props.agent) : undefined,
            workspaceOnly: props.agent ? workspaceAccessEnforced(props.agent) : false,
            accountUsage: props.accountUsage,
            onChange: (model, provider, accountId, effort) =>
              void selectAndConfirmModel(model, provider, accountId, effort),
            onReasoningEffortChange: (effort) => void selectAndConfirmReasoning(effort),
            fastMode: fastMode(),
            ultrafast: ultrafast(),
            onFastModeChange: fastModeChange(),
          }}
          threads={
            <Show when={props.threads}>
              {(threads) => (
                <ThreadHeader {...threads().header} onNew={startNewThread} onMoveToSide={moveThreadToPanel} />
              )}
            </Show>
          }
          pinnedMessages={pinnedMessages()}
          onHandsOff={openHandsOff()}
        />
      }
    >
      {(agent) => (
        <header class="simple-chat-header">
          <div class="simple-chat-header-spacer" aria-hidden="true" />
          <Button
            type="button"
            variant="ghost"
            class="simple-chat-pill"
            aria-label={agent().name}
            onPointerEnter={() => void loadAgentSettingsPanel()}
            onClick={toggleSimpleDetails}
          >
            <AgentAvatar agent={agent()} class="simple-chat-pill-avatar" />
            <span class="simple-chat-pill-name">{agent().name}</span>
          </Button>
          <div class="simple-chat-header-actions">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              class={["simple-chat-header-btn", { "is-active": sidePanelOpen() }]}
              aria-label={sidePanelOpen() ? t("conversation.sidePanel.close") : t("conversation.sidePanel.open")}
              title={sidePanelOpen() ? t("conversation.sidePanel.close") : t("conversation.sidePanel.open")}
              aria-expanded={sidePanelOpen() ? "true" : "false"}
              onClick={() => {
                void loadAgentSettingsPanel();
                toggleSidePanel();
              }}
            >
              <PanelRight aria-hidden="true" />
            </Button>
          </div>
        </header>
      )}
    </Show>
  );
}
