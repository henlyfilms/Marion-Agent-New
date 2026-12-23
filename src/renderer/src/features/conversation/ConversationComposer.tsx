import {
  type AgentProviderId,
  agentSteersTurns,
  foreignProvider,
  isKnownAgentProvider,
} from "@marion/contracts/agent-providers";
import {
  type AccountUsageLimit,
  type AgentReasoningEffort,
  type AgentWait,
  AUTOMATIC_VOICE_LANGUAGE,
  agentNextProviderAccountId,
  CUSTOM_PROVIDER_DEFAULT_INPUTS,
  CUSTOM_PROVIDER_INPUT_KINDS,
  type CustomProviderModel,
  type CustomProviderSummary,
  canPreviewAttachment,
  customProviderOfModel,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  isVoiceModelId,
  LOCAL_SERVER_ID,
  type QueueSnapshot,
  queueHoldWorker,
  routineRunsTurn,
  savedCustomModelId,
  VOICE_MODELS,
  type VoiceModelStatus,
  type VoiceSettings,
  workspaceAccessEnforced,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { spentUsageWindow } from "@marion/team-client/plan-limits";
import {
  Button,
  CopyButton,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  toast,
} from "@marion/ui";
import { ProviderModelPicker, reasoningLabel } from "@marion/ui/components/ProviderModelPicker";
import { findModelOption } from "@marion/ui/components/provider-accounts";
import { AwaitingReplies } from "@marion/ui/features/conversation/AwaitingReplies";
import { BuilderLocationSelect } from "@marion/ui/features/conversation/BuilderLocationSelect";
import { ComposerAddMenu } from "@marion/ui/features/conversation/ComposerAddMenu";
import { ComposerAttachmentRow } from "@marion/ui/features/conversation/ComposerAttachmentRow";
import { ComposerEditor } from "@marion/ui/features/conversation/ComposerEditor";
import { ComposerErrorBanner } from "@marion/ui/features/conversation/ComposerErrorBanner";
import {
  ComposerNotice,
  ComposerSignInNotice,
  ComposerUpdateNotice,
  ComposerUsageLimitNotice,
} from "@marion/ui/features/conversation/ComposerNotice";
import { ComposerReplyPreview } from "@marion/ui/features/conversation/ComposerReplyPreview";
import { ComposerSendControl, type ComposerSendVoice } from "@marion/ui/features/conversation/ComposerSendControl";
import { ComposerStackCard } from "@marion/ui/features/conversation/ComposerStackCard";
import {
  ComposerCompactionNotice,
  ContextUsageMeter,
  contextUsageView,
} from "@marion/ui/features/conversation/ContextUsage";
import { commandForSubmit } from "@marion/ui/features/conversation/composer-commands";
import { type OpenWaitItem, OpenWaits } from "@marion/ui/features/conversation/OpenWaits";
import { SpeakingBar } from "@marion/ui/features/conversation/SpeakingBar";
import { ComposerVoiceControls, type ComposerVoiceMenu } from "@marion/ui/features/conversation/VoiceRecordingMorph";
import { useText } from "@marion/ui/text";
import { usesTouchLayout } from "@marion/ui/utils";
import {
  createEffect,
  createMemo,
  createSignal,
  createStore,
  Loading,
  lazy,
  onSettled,
  Show,
  snapshot,
} from "solid-js";
import { appPort } from "../../app-port";
import { registerEditSurface } from "../../edit-commands";
import { deviceSendShortcut, sendShortcutAriaKey, sendShortcutHintKey } from "../../send-shortcut-preference";
import { readableAgentError } from "../agents/agent-error-text";
import { customProviderRestartMessage } from "../custom-providers/custom-provider-restart";
import { useCustomProviders } from "../custom-providers/custom-providers-context";
import { MissionComposerCard } from "../missions/MissionComposerCard";
import { useServers } from "../servers/servers-context";
import { createModelDefaults } from "../settings/model-defaults-view";
import { voicePort } from "../settings/voice-port";
import { speechReading } from "../speech/speech-playback";
import { stopSpokenReply } from "../speech/speech-replies";
import { appDefaultModels } from "./app-default-models";
import { ConversationBrowserTabNotice } from "./ConversationBrowserTabNotice";
import { copyComposerSelection, readComposerCopy } from "./composer-clipboard";
import { composerCommands } from "./composer-command-list";
import { createComposerResize } from "./composer-resize";
import { useConversationController } from "./conversation-controller-context";
import { composerDraftKey } from "./conversation-keys";
import { useConversationViewScope } from "./conversation-scope";
import { selectableDictationModels } from "./dictation-model-picker";
import { ScreenshotPicker } from "./ScreenshotPicker";
import { screenshotsPort } from "./screenshots-port";
import { conversationOwnerId, currentConversationTarget } from "./stores/composer-store";
import { TaskTeachSheetAdapter } from "./TaskTeachSheetAdapter";
import { VoiceFailureCard } from "./VoiceFailureCard";
import {
  connectedVoiceInputDeviceId,
  listAudioInputDevices,
  readVoiceInputDeviceId,
  SYSTEM_DEFAULT_MICROPHONE_ID,
  type VoiceInputDeviceOption,
  writeVoiceInputDeviceId,
} from "./voice-input-device";

const [dismissedCompactions, setDismissedCompactions] = createSignal<Record<string, string>>({});
const [dismissedUsageLimits, setDismissedUsageLimits] = createStore<Record<string, Record<string, string>>>({});

export function ConversationComposer() {
  const {
    agentReady,
    providerUpdateRequired,
    attachmentAction,
    attachmentBusy,
    uploadFailed,
    currentUploads,
    removeUpload,
    retryUpload,
    awaitingReplies,
    dismissAwaitingReplies,
    stopAwaitingReply,
    openWaitingAgent,
    composerFocusRequest,
    composerHasContent,
    currentChatConversationKey,
    currentChatError,
    currentChatErrorReference,
    currentChatErrorRun,
    currentChatErrorLink,
    currentChatErrorDetails,
    currentChatErrorNotice,
    currentDraft,
    dismissCurrentChatErrors,
    installedSkills,
    installedSkillsLoadFailed,
    mcpServers,
    editQueuedMessage,
    cancelQueuedMessageEdit,
    editingDeliveryId,
    editingPendingSave,
    openAttachmentPicker,
    pasteFiles,
    presentedQueueDeliveries,
    previewAttachment,
    openExternalMessageUrl,
    props,
    quoteRequest,
    openQuote,
    taggableBrowserTabs,
    taggableThreads,
    openTaggedReference,
    queuePanelVisible,
    queueOpen,
    renderedQueueDeliveries,
    releaseCutAttachments,
    removeAttachment,
    reorderPresentedQueue,
    replyTarget,
    setComposerFocusRequest,
    setAttachmentPickerElement,
    setShowComposerActions,
    showComposerActions,
    startVoiceRecording,
    stopVoiceRecording,
    cancelVoiceRecording,
    submitComposer,
    steerComposer,
    offlineQueue,
    composerAnswersPrompt,
    submitting,
    rowDraftAttachments,
    currentPastePreviews,
    updateCurrentDraft,
    moveDraftToAgent,
    updateTeamTyping,
    voiceElapsedSeconds,
    voiceLevels,
    voiceLimitNotice,
    dismissVoiceLimitNotice,
    voiceLanguageNotice,
    dismissVoiceLanguageNotice,
    chooseOtherVoiceLanguage,
    voiceLiveText,
    voicePhase: sharedVoicePhase,
    voiceThreadKey,
    voiceRecordingInOtherChat,
    voiceModelProgress,
    currentPausedDictation,
    commitComposerDictation,
    noteComposerEdit,
    resumeDictation,
    discardPausedDictation,
    undoDictation,
    redoDictation,
    sideQuestionAvailable,
    openSideQuestion,
    voiceConversationAvailable,
    voiceConversationOpen,
    toggleVoiceConversation,
    sendStarting,
    channel,
    providerSilentMinutes,
    providerOffline,
    agentProviderName,
    sideThreadOpen,
    canTeachBrowserTask,
    openBrowserTeach,
    currentVoiceFailure,
    retryHeldDictation,
    discardHeldDictation,
    dismissVoiceFailure,
    downloadVoiceModel,
    screenshotsAvailable,
    screenshotPickerOpen,
    setScreenshotPickerOpen,
    openScreenshotPicker,
    attachScreenshot,
    screenshotShortcutLabel,
    isScreenshotShortcut,
    settingsProvider,
    settingsModel,
    settingsReasoning,
    settingsReady,
    selectAndConfirmModel,
    selectAndConfirmReasoning,
    fastMode,
    ultrafast,
    fastModeChange,
    builderLocation,
    changeBuilderLocation,
    askSideQuestion: sendSideQuestion,
    startNewThread,
    openChatSearch,
    openAgentSettingRow,
    setActiveRightPanel,
  } = useConversationViewScope();
  const { t, format, errorMessage, sourceText: localizeSourceText } = useText();
  const localEndpoints = useCustomProviders();
  const voicePhase = () =>
    voiceThreadKey() === undefined && !voiceRecordingInOtherChat() ? sharedVoicePhase() : "idle";
  const threadVoiceBusy = () =>
    (voiceThreadKey() !== undefined || voiceRecordingInOtherChat()) && sharedVoicePhase() !== "idle";
  const messageLabel = () =>
    channel
      ? t("channel.composer.placeholder", { name: channel.name() })
      : props.agent?.name
        ? t("composer.placeholder.message", { name: props.agent.name })
        : t("composer.placeholder.messageAgent");
  const modelDefaults = createModelDefaults();
  const [skillPickerRequest, setSkillPickerRequest] = createSignal(0);
  const pickSkill = () => (channel ? undefined : () => setSkillPickerRequest((current) => current + 1));
  const teachTask = () => (channel || !canTeachBrowserTask() ? undefined : () => void openBrowserTeach());
  const askSideQuestion = () => {
    if (channel || !sideQuestionAvailable()) return undefined;
    return () => {
      const draft = currentDraft();
      const text = draft.attachments.length === 0 ? draft.text : "";
      if (text) updateCurrentDraft({ text: "" });
      openSideQuestion(text);
    };
  };
  const openVoiceConversation = () =>
    voiceConversationAvailable() && !voiceConversationOpen() ? toggleVoiceConversation : undefined;
  const moveToChatMenu = () => {
    if (channel || !props.agent || editingDeliveryId()) return undefined;
    const currentAgentId = props.agent.id;
    const targets = props.agents
      .filter((candidate) => candidate.id !== currentAgentId)
      .map((candidate) => ({
        id: candidate.id,
        name: candidate.name,
        avatarSeed: candidate.avatarSeed,
        avatarHue: candidate.avatarHue,
        avatarUrl: candidate.avatarUrl,
      }));
    if (targets.length === 0) return undefined;
    const draft = currentDraft();
    const hasPrompt = draft.text.trim().length > 0;
    const hasFiles = draft.attachments.length > 0;
    if (!hasPrompt && !hasFiles) return undefined;
    return {
      targets,
      canMovePromptAndFiles: hasPrompt || hasFiles,
      canMoveFilesOnly: hasFiles,
      onMovePromptAndFiles: (targetAgentId: string) => moveDraftToAgent(targetAgentId, "prompt-and-files"),
      onMoveFilesOnly: (targetAgentId: string) => moveDraftToAgent(targetAgentId, "files-only"),
    };
  };
  const sendVoice = (): ComposerSendVoice | undefined => {
    if (!(props.agent || channel) || !voiceConversationAvailable()) return undefined;
    if (composerHasContent() || editingDeliveryId() || sharedVoicePhase() !== "idle") return undefined;
    if (attachmentBusy() || uploadFailed() || submitting() || !agentReady() || providerUpdateRequired())
      return undefined;
    if (voiceConversationOpen()) return "end";
    return sendStarting() ? undefined : "start";
  };
  const savePending = () => Boolean(editingDeliveryId() && editingPendingSave());
  const uploadFiles = createMemo(() =>
    currentUploads().flatMap((upload) =>
      upload.files.map((file, index) => ({
        key: `${upload.requestId}:${index}`,
        uploadId: upload.requestId,
        name: file.name,
        size: file.size,
        sent: upload.files.length === 1 ? upload.sent : null,
        error: upload.error,
      })),
    ),
  );
  const composerAttachmentRow = () =>
    rowDraftAttachments().length > 0 || currentPastePreviews().length > 0 || uploadFiles().length > 0;
  const composerResize = createComposerResize({
    full: () => currentDraft().text.includes("\n") || composerAttachmentRow(),
    empty: () => currentDraft().text.length === 0,
    conversationKey: () => currentChatConversationKey() ?? "",
  });
  const editorLocked = () =>
    !agentReady() &&
    !((props.agent || channel) && (props.agentStatus.phase === "starting" || props.agentStatus.phase === "restarting"));
  const queueOwner = () => {
    const target = currentConversationTarget(props);
    return target && `${target.serverId}:${target.agentId}`;
  };
  const controller = useConversationController();
  const { computers, activeServerId } = useServers();
  const otherComputerName = () => computers().computers.find(({ id }) => id === activeServerId())?.name;
  const feedbackFix = () => {
    const target = currentConversationTarget(props);
    if (!target || channel) return undefined;
    const fix = controller.feedbackFixes()[composerDraftKey(target)];
    return fix && currentDraft().text.trim() ? { target, fix } : undefined;
  };
  const awaitingVisible = () => awaitingReplies().length > 0;
  const waitItems = createMemo(() => openWaitItems(props.waits ?? [], props.queue));
  const waitsVisible = () => waitItems().length > 0 && Boolean(props.onCancelWait);
  const queueRows = () => (queueOpen() ? presentedQueueDeliveries() : renderedQueueDeliveries());
  const voiceAvailable = () => true;
  const [voiceSettings, setVoiceSettings] = createSignal<VoiceSettings | null>(null);
  const [voiceStatuses, setVoiceStatuses] = createSignal<VoiceModelStatus[]>([]);
  const microphoneNames = {
    get systemDefault() {
      return t("composer.voice.microphone.systemDefault");
    },
    unnamed: (index: number) => t("composer.voice.microphone.unnamed", { index }),
  };
  const [voiceMicrophones, setVoiceMicrophones] = createSignal<VoiceInputDeviceOption[]>(() => [
    { id: SYSTEM_DEFAULT_MICROPHONE_ID, name: microphoneNames.systemDefault },
  ]);
  const [selectedMicrophoneId, setSelectedMicrophoneId] = createSignal<string>(readVoiceInputDeviceId());
  let voiceMenuGeneration = 0;
  let voiceRefresh = 0;
  const refreshVoiceMenu = () => {
    const refresh = ++voiceRefresh;
    const generation = ++voiceMenuGeneration;
    const voice = voicePort().voice;
    void listAudioInputDevices(microphoneNames).then((devices) => {
      if (refresh === voiceRefresh) setVoiceMicrophones(devices);
    });
    void Promise.all([voice.getSettings(), voice.getModelStatuses()])
      .then(([settings, statuses]) => {
        if (generation === voiceMenuGeneration) setVoiceSettings(settings);
        if (refresh === voiceRefresh) setVoiceStatuses(statuses);
      })
      .catch(() => undefined);
  };
  const selectVoiceMicrophone = (deviceId: string) => {
    setSelectedMicrophoneId(deviceId);
    writeVoiceInputDeviceId(deviceId);
  };
  const selectVoiceModel = (modelId: string) => {
    if (!isVoiceModelId(modelId)) return;
    const generation = ++voiceMenuGeneration;
    const previous = voiceSettings();
    const voice = voicePort().voice;
    void (async () => {
      try {
        const base = previous ?? (await voice.getSettings().catch(() => null));
        if (generation !== voiceMenuGeneration) return;
        const next: VoiceSettings = base ? { ...base, modelId } : { modelId, language: AUTOMATIC_VOICE_LANGUAGE };
        setVoiceSettings(next);
        const saved = await voice.setSettings(next);
        if (generation === voiceMenuGeneration) setVoiceSettings(saved);
      } catch (error: unknown) {
        if (generation !== voiceMenuGeneration) return;
        setVoiceSettings(previous);
        toast.error(errorMessage(error, t("settings.voice.saveFailed")), {});
      }
    })();
  };
  const voiceMenu = createMemo<ComposerVoiceMenu>(() => ({
    microphones: voiceMicrophones(),
    selectedMicrophoneId: connectedVoiceInputDeviceId(selectedMicrophoneId(), voiceMicrophones()),
    onSelectMicrophone: selectVoiceMicrophone,
    models: selectableDictationModels(voiceSettings()?.modelId, voiceStatuses()).map((model) => ({
      id: model.id,
      name: model.name,
    })),
    selectedModelId: voiceSettings()?.modelId ?? null,
    onSelectModel: selectVoiceModel,
    onOpenSettings: props.onOpenVoiceSettings,
    onOpenChange: (open) => {
      if (open) refreshVoiceMenu();
    },
  }));
  const speaking = () => {
    const reading = speechReading();
    return reading &&
      reading.agentId === conversationOwnerId(props) &&
      reading.serverId === (props.server?.id ?? "local") &&
      !voiceConversationOpen()
      ? reading
      : null;
  };
  const speakingAgent = () => (channel ? channel.voiceAgent() : props.agent);
  const context = () =>
    props.contextState?.agentId === props.agent?.id && props.contextState?.threadId === props.agent?.threadId
      ? props.contextState
      : undefined;
  const newChat = () =>
    props.agent && props.onClearAgentContext ? { agent: props.agent, start: props.onClearAgentContext } : undefined;
  const newChatMenuItem = () => {
    const action = newChat();
    return action && { ...action, disabled: context()?.compaction?.status === "running" };
  };
  const compaction = () => {
    const value = context()?.compaction;
    return value && value.id !== dismissedCompactions()[currentChatConversationKey() ?? ""] ? value : null;
  };
  const working = () => Boolean(props.activeTurnId || props.subagentTurnId);
  const currentModelOption = createMemo(() =>
    findModelOption(props.modelOptions, props.agentStatus?.providers, settingsProvider(), settingsModel()),
  );
  const commandEfforts = createMemo(() => {
    const option = currentModelOption();
    if (!option || option.reasoningEffortConfigurable === false) return [];
    return option.supportedReasoningEfforts;
  });
  const commands = createMemo(() => {
    const agent = channel ? undefined : props.agent;
    const agentId = agent?.id;
    const openRow = (
      row: "agent.model" | "agent.memories" | "agent.skills" | "agent.instructions" | "agent.routines",
    ) => (agentId ? () => openAgentSettingRow(agentId, row) : undefined);
    const sideQuestion = askSideQuestion();
    const fastChange = fastModeChange();
    return composerCommands({
      text: { t, errorMessage },
      clearContext: agent ? props.onClearAgentContext : undefined,
      compactContext: agent ? props.onCompactAgentContext : undefined,
      compactionRunning: context()?.compaction?.status === "running",
      stop: channel ? undefined : props.onStop,
      working: working(),
      ownerCommands: agent !== undefined,
      sideQuestion: sideQuestion
        ? (question) => {
            openSideQuestion();
            if (question.trim()) sendSideQuestion(question.trim());
          }
        : undefined,
      newThread: agent && props.threads?.header.onNew ? startNewThread : undefined,
      search: (query) => openChatSearch(query),
      openModel: openRow("agent.model"),
      efforts: agent ? commandEfforts() : [],
      effort: settingsReasoning(),
      effortLabel: (effort) => reasoningLabel(effort, t),
      setEffort: agent ? selectAndConfirmReasoning : undefined,
      fastMode:
        agent && currentModelOption()?.fastServiceTier
          ? { on: fastMode(), set: (on) => fastChange(on, on && ultrafast()) }
          : undefined,
      openMemories: openRow("agent.memories"),
      openSkills: openRow("agent.skills"),
      openInstructions: openRow("agent.instructions"),
      openRoutines: openRow("agent.routines"),
      openSettings: agentId ? () => setActiveRightPanel("settings", agentId) : undefined,
      openMarketplace: props.onOpenMarketplace,
      openUsage: props.onOpenUsage ? () => props.onOpenUsage?.(null) : undefined,
      openBilling: props.onOpenBilling,
      attach: attachmentBusy() ? undefined : openAttachmentPicker,
      screenshots: screenshotsAvailable() ? () => void openScreenshotPicker() : undefined,
      voice: openVoiceConversation(),
      teach: teachTask(),
    });
  });
  const runTypedCommand = (): boolean => {
    const draft = currentDraft();
    if (editingDeliveryId()) return false;
    const typed = commandForSubmit(commands(), draft.text);
    if (!typed) return false;
    updateCurrentDraft({ text: "" });
    void Promise.resolve(typed.command.run(typed.argument));
    return true;
  };
  const submitOrRunCommand = () => {
    if (!runTypedCommand()) submitComposer();
  };

  const signInRequired = createMemo(() => {
    const provider = props.agent?.provider;
    if (!provider || !props.onSignInProvider) return null;
    if (provider === "opencode") return null;
    const status = props.agentStatus.providers?.find((item) => item.id === provider);
    return status?.state === "sign-in-required" ? status : null;
  });
  const updateOpenCodeKey = () => {
    if (props.agent?.provider !== "opencode") return undefined;
    const error = currentChatError();
    const keyError = (["error.provider.opencodeKeyExpired", "error.provider.opencodeKeyRefused"] as const).some(
      (key) => error === localizeSourceText(sourceText(key)),
    );
    return keyError ? props.onManageProviders : undefined;
  };
  const errorInChat = (error: string) => {
    for (let index = props.messages.length - 1; index >= 0; index -= 1) {
      const message = props.messages[index];
      if (message?.author === "you") return false;
      const marker = message?.actionMarker;
      if (
        (marker?.kind === "sign-in-failure" || marker?.kind === "no-answer") &&
        readableAgentError(marker.text) === error
      )
        return true;
    }
    return false;
  };
  const errorBannerAction = () => {
    const updateKey = updateOpenCodeKey();
    if (updateKey)
      return (
        <Button variant="outline" size="sm" type="button" onClick={(event) => updateKey(event.currentTarget)}>
          {t("composer.updateKey.action")}
        </Button>
      );
    const link = currentChatErrorLink();
    if (link)
      return (
        <Button
          variant="outline"
          size="sm"
          type="button"
          onClick={() => void openExternalMessageUrl(link, { ownBrowser: true })}
        >
          {t("composer.verifyAccount.action")}
        </Button>
      );
    const details = currentChatErrorDetails();
    if (details)
      return (
        <CopyButton
          value={details}
          variant="outline"
          size="sm"
          label={t("agent.error.copyDetails")}
          onCopyError={() => toast.error(t("app.clipboard.copyFailed"))}
        />
      );
    return undefined;
  };
  const steers = () => !props.agent || agentSteersTurns(props.agent, props.modelOptions);
  const sendQueued = () => (steers() ? props.onSteerQueuedMessage : props.onSendQueuedMessageNow);
  const routineTurn = () => routineRunsTurn(props.queue?.deliveries, props.activeTurnId);
  const steerRefused = () => steers() && routineTurn();
  const steerOnTab = () =>
    props.activeTurnId &&
    !channel &&
    sendQueued() &&
    !steerRefused() &&
    !editingDeliveryId() &&
    composerHasContent() &&
    sharedVoicePhase() === "idle" &&
    agentReady() &&
    !attachmentBusy() &&
    !uploadFailed() &&
    !submitting()
      ? steerComposer
      : undefined;
  const textOnlyCustomModel = createMemo(() => {
    const agent = props.agent;
    if (channel || agent?.provider !== "pi" || !props.onUpdateCustomProvider) return undefined;
    if (!currentDraft().attachments.some((attachment) => attachment.kind === "image")) return undefined;
    const endpoint = customProviderOfModel(agent.model, props.customProviders ?? []);
    if (endpoint?.harness !== "pi") return undefined;
    const model = endpoint.models.find(
      (item) => savedCustomModelId(endpoint.id, endpoint.harness, item.id) === agent.model,
    );
    if (!model || (model.inputs ?? CUSTOM_PROVIDER_DEFAULT_INPUTS.pi).includes("image")) return undefined;
    return { endpoint, model };
  });
  const [allowingImages, setAllowingImages] = createSignal(false);
  const allowImages = async (endpoint: CustomProviderSummary, model: CustomProviderModel) => {
    const update = props.onUpdateCustomProvider;
    if (!update || allowingImages()) return;
    setAllowingImages(true);
    try {
      const restart = await update({
        id: endpoint.id,
        name: endpoint.name,
        baseUrl: endpoint.baseUrl,
        models: snapshot(endpoint.models).map((item) =>
          item.id === model.id
            ? {
                ...item,
                inputs: CUSTOM_PROVIDER_INPUT_KINDS.filter((kind) => kind === "image" || item.inputs?.includes(kind)),
              }
            : item,
        ),
      });
      toast.success(customProviderRestartMessage("Saved", restart, t));
    } catch (error) {
      toast.error(errorMessage(error, t("customProvider.saveFailed")));
    } finally {
      setAllowingImages(false);
    }
  };
  const providerWaitNotice = createMemo(() => {
    const provider = agentProviderName();
    if (!provider) return null;
    if (providerOffline())
      return { title: t("composer.providerWait.offlineTitle"), body: t("composer.providerWait.offline", { provider }) };
    const minutes = providerSilentMinutes();
    if (minutes === null) return null;
    const duration = format.number(minutes, { style: "unit", unit: "minute", unitDisplay: "long" });
    return { title: undefined, body: t("composer.providerWait.silent", { provider, duration }) };
  });
  const unreadableContent = () =>
    props.agent?.provider === "opencode" &&
    currentChatError() === localizeSourceText(sourceText("error.provider.opencodeUnreadableContent"));
  const chatErrorTone = createMemo<"warning" | "danger">((previous) => {
    if (!currentChatError()) return previous ?? "danger";
    return unreadableContent() || currentChatErrorNotice() ? "warning" : "danger";
  });
  const [now, setNow] = createSignal(Date.now());
  const agentAccountId = () => props.agent?.providerAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID;
  const agentUsageLimit = (limit: AccountUsageLimit) =>
    limit.id === props.agent?.provider && (limit.accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID) === agentAccountId();
  const usageExhausted = createMemo(() => {
    const provider = props.agent?.provider;
    if (!provider || !isKnownAgentProvider(provider)) return null;
    const spent = spentUsageWindow(props.accountUsage?.limits, provider, agentAccountId(), props.agent?.model, now());
    if (!spent) return null;
    const { slot, window, covers, onCredits } = spent;
    return {
      provider,
      resetsAt: window.resetsAt,
      covers,
      onCredits,
      key: JSON.stringify([slot, window.windowDurationMins, onCredits]),
    };
  });
  const usageNoticeAccount = () => {
    const status = props.agentStatus.providers?.find((provider) => provider.id === props.agent?.provider);
    const email = status?.accounts?.find((account) => account.id === agentAccountId())?.email ?? status?.email;
    return JSON.stringify([props.agent?.provider, agentAccountId(), email]);
  };
  const usageNotice = () => {
    const spent = usageExhausted();
    return spent &&
      !signInRequired() &&
      spent.covers &&
      dismissedUsageLimits[usageNoticeAccount()]?.[currentChatConversationKey() ?? ""] !== spent.key
      ? spent
      : null;
  };
  createEffect(
    () => ({
      account: usageNoticeAccount(),
      spent: usageExhausted(),
      loaded: props.accountUsage?.limits.some(
        (limit) => agentUsageLimit(limit) && (limit.primary !== null || limit.secondary !== null),
      ),
    }),
    ({ account, spent, loaded }) => {
      if (loaded && !spent) {
        setDismissedUsageLimits((state) => {
          delete state[account];
        });
      }
    },
  );
  createEffect(
    () => usageExhausted()?.resetsAt ?? null,
    (resetsAt) => {
      if (resetsAt === null) return;
      const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, resetsAt * 1_000 - Date.now()));
      return () => window.clearTimeout(timer);
    },
  );
  const sendLabel = () => {
    if (editingDeliveryId()) return t("composer.send.saveQueued");
    if (voicePhase() === "recording") return t("composer.send.voice");
    return composerAnswersPrompt() ? t("composer.send.answer") : t("composer.send.message");
  };
  const sendKeyShortcuts = () =>
    voicePhase() === "recording" ? undefined : sendShortcutAriaKey(deviceSendShortcut(props.platform));
  const sendTitle = () =>
    voicePhase() === "recording"
      ? undefined
      : t(sendShortcutHintKey(deviceSendShortcut(props.platform), editingDeliveryId() ? "save" : "send"));
  const sendFromButton = () => {
    submitOrRunCommand();
    if (!usesTouchLayout()) setComposerFocusRequest((current) => current + 1);
  };
  const SendControl = () => (
    <ComposerSendControl
      stop={Boolean(
        (props.activeTurnId || props.subagentTurnId) &&
          !editingDeliveryId() &&
          !composerHasContent() &&
          voicePhase() !== "recording",
      )}
      onStop={props.onStop}
      voice={sendVoice()}
      onVoice={toggleVoiceConversation}
      label={sendLabel()}
      keyShortcuts={sendKeyShortcuts()}
      title={sendTitle()}
      disabled={
        attachmentBusy() ||
        uploadFailed() ||
        submitting() ||
        !agentReady() ||
        Boolean(providerUpdateRequired()) ||
        threadVoiceBusy() ||
        voicePhase() === "preparing" ||
        voicePhase() === "requesting" ||
        voicePhase() === "transcribing"
      }
      busy={submitting()}
      onSend={sendFromButton}
    />
  );
  return (
    <Show
      when={!channel?.readOnly()}
      fallback={
        <div class="channel-preview-notice">
          <p>{t("channel.conversation.archivedNotice")}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => channel?.restore()}>
            {t("sidebar.channelMenu.restore")}
          </Button>
        </div>
      }
    >
      <ComposerBody />
    </Show>
  );
  function SignInCard(card: { provider: AgentProviderId }) {
    return (
      <Show when={card.provider} keyed>
        {(provider) => (
          <ComposerSignInNotice
            provider={provider}
            signingIn={signInRequired()?.connectionState === "connecting"}
            onSignIn={(provider) => props.onSignInProvider?.(provider)}
            onSignInWithCode={props.onSignInWithCodeProvider}
          />
        )}
      </Show>
    );
  }
  function ComposerBody() {
    let wrap: HTMLDivElement | undefined;
    onSettled(() =>
      registerEditSurface({
        owns: (element) => !element || element === document.body || Boolean(wrap?.contains(element)),
        run: (command) => (command === "undo" ? undoDictation() : redoDictation()),
      }),
    );
    return (
      <div
        ref={(element) => {
          wrap = element;
        }}
        class={["composer-wrap", { "conversation-covered": sideThreadOpen() }]}
        inert={sideThreadOpen()}
      >
        {channel ? <channel.AboveComposer /> : null}
        <Show when={speaking() && speakingAgent()}>
          {(agent) => (
            <SpeakingBar
              agent={agent()}
              caption={speaking()?.part ?? ""}
              levels={speaking()?.levels ?? []}
              onStop={stopSpokenReply}
            />
          )}
        </Show>
        <div class="composer-stack">
          <ComposerStackCard when={awaitingVisible() && awaitingReplies()}>
            {(items) => (
              <AwaitingReplies
                items={items()}
                title={channel ? t("chat.awaiting.subtasks") : undefined}
                onDismiss={dismissAwaitingReplies}
                onOpenAgent={openWaitingAgent}
                onSteer={
                  props.activeTurnId && !channel && steers() && !steerRefused() ? props.onSteerQueuedMessage : undefined
                }
                onStop={channel ? (channel.readOnly() ? undefined : channel.stopAwaitingReply) : stopAwaitingReply}
                stopDisplay={channel ? undefined : "icon"}
              />
            )}
          </ComposerStackCard>
          <ComposerStackCard when={waitsVisible() && props.onCancelWait && waitItems()}>
            {(items) => (
              <OpenWaits
                items={items()}
                onCancel={(waitId) => props.onCancelWait?.(waitId)}
                onShowRequest={
                  props.onOpenSearchMessage
                    ? (waitId) => {
                        const wait = props.waits?.find((entry) => entry.id === waitId);
                        if (wait) void props.onOpenSearchMessage?.(wait.requestMessageId);
                      }
                    : undefined
                }
              />
            )}
          </ComposerStackCard>
          <MissionComposerCard
            agentId={
              !channel && (props.server?.id ?? LOCAL_SERVER_ID) === LOCAL_SERVER_ID ? (props.agent?.id ?? null) : null
            }
            onOpen={props.agent ? () => props.agent && setActiveRightPanel("settings", props.agent.id) : undefined}
          />
          <div
            class="agent-queue-slot"
            data-open={queueOpen() ? "true" : "false"}
            aria-hidden={queueOpen() ? undefined : "true"}
            inert={queueOpen() ? undefined : true}
          >
            <div class="agent-queue-slot-inner">
              <Show when={queuePanelVisible() ? queueOwner() : undefined} keyed>
                {(_owner) => (
                  <Loading>
                    <QueuePanel
                      deliveries={queueRows()}
                      hold={queueHoldWorker(props.queue?.hold) === props.agent?.id ? null : props.queue?.hold}
                      agents={props.agents}
                      skills={installedSkills()}
                      editingDeliveryId={editingDeliveryId()}
                      canSteer={Boolean(props.activeTurnId) && !steerRefused()}
                      onSteer={sendQueued()}
                      sendsNow={!steers()}
                      routineRuns={props.queue?.deliveries.some(
                        (delivery) =>
                          delivery.sender.kind === "routine" &&
                          (delivery.status === "starting" || delivery.status === "running"),
                      )}
                      onRunAsTask={props.threads?.onRunQueuedMessage}
                      onCancel={props.onCancelQueuedMessage}
                      onEdit={editQueuedMessage}
                      onReorder={reorderPresentedQueue}
                      onSetPaused={props.onSetQueuePaused}
                    />
                  </Loading>
                )}
              </Show>
            </div>
          </div>
          <ComposerStackCard when={providerWaitNotice()}>
            {(notice) => <ComposerNotice title={notice().title} body={notice().body} />}
          </ComposerStackCard>
          <ConversationBrowserTabNotice />
          <TaskTeachSheetAdapter />
          <ComposerStackCard when={textOnlyCustomModel()}>
            {(shown) => (
              <ComposerNotice
                body={t("composer.imageInput.body", { model: shown().model.name })}
                action={
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    loading={allowingImages()}
                    loadingLabel={t("composer.imageInput.pending")}
                    aria-label={t("composer.imageInput.label", { model: shown().model.name })}
                    onClick={() => void allowImages(shown().endpoint, shown().model)}
                  >
                    {t("composer.imageInput.action")}
                  </Button>
                }
              />
            )}
          </ComposerStackCard>
          <ComposerStackCard when={editingDeliveryId()}>
            {() => (
              <ComposerNotice
                body={t("composer.queueEdit.body")}
                action={
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    disabled={submitting() || attachmentBusy()}
                    onClick={() => void cancelQueuedMessageEdit()}
                  >
                    {t("composer.queueEdit.cancel")}
                  </Button>
                }
              />
            )}
          </ComposerStackCard>
          <ComposerStackCard
            when={(() => {
              const target = props.agent
                ? { agentId: props.agent.id, serverId: props.server?.id ?? "local" }
                : undefined;
              const queued = offlineQueue.itemsFor(target);
              return queued.length > 0 ? queued : undefined;
            })()}
          >
            {(queued) => {
              const first = () => queued()[0];
              const preview = () => {
                const text = first()?.text.trim() ?? "";
                return text.length > 80 ? `${text.slice(0, 77)}…` : text;
              };
              return (
                <ComposerNotice
                  tone="info"
                  title={t("composer.offline.queuedTitle", { count: queued().length })}
                  body={t("composer.offline.queuedBody", { preview: preview() })}
                  action={
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      onClick={() => {
                        for (const item of queued()) offlineQueue.remove(item.id);
                      }}
                    >
                      {t("composer.offline.clear")}
                    </Button>
                  }
                />
              );
            }}
          </ComposerStackCard>
          <ComposerStackCard when={feedbackFix()}>
            {(request) => (
              <ComposerNotice
                body={t("composer.feedbackFix.body", { number: String(request().fix.number) })}
                action={
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    onClick={() => controller.cancelFeedbackFix(request().target)}
                  >
                    {t("composer.feedbackFix.cancel")}
                  </Button>
                }
              />
            )}
          </ComposerStackCard>
          <ComposerStackCard when={currentVoiceFailure()}>
            {(notice) => (
              <VoiceFailureCard
                notice={notice()}
                onRetry={() => void retryHeldDictation()}
                onDiscard={() => {
                  discardHeldDictation();
                  setComposerFocusRequest((current) => current + 1);
                }}
                onDismiss={() => {
                  dismissVoiceFailure();
                  setComposerFocusRequest((current) => current + 1);
                }}
                onDownloadModel={() => void downloadVoiceModel()}
                onOpenMicrophoneSettings={() => void appPort().openExternal("mac-microphone")}
              />
            )}
          </ComposerStackCard>
          <ComposerStackCard when={voicePhase() === "idle" && currentPausedDictation()}>
            {() => (
              <ComposerNotice
                tone="info"
                body={t("composer.voice.paused")}
                action={
                  <Button
                    type="button"
                    size="sm"
                    aria-label={t("composer.voice.resumeLabel")}
                    disabled={threadVoiceBusy() || !agentReady()}
                    onClick={resumeDictation}
                  >
                    {t("composer.voice.resume")}
                  </Button>
                }
                onDismiss={discardPausedDictation}
              />
            )}
          </ComposerStackCard>
          <ComposerStackCard when={voiceLimitNotice()}>
            {() => (
              <ComposerNotice
                body={t("composer.voice.limitReached")}
                onDismiss={() => {
                  dismissVoiceLimitNotice();
                  setComposerFocusRequest((current) => current + 1);
                }}
              />
            )}
          </ComposerStackCard>
          <ComposerStackCard when={voiceLanguageNotice()}>
            {() => (
              <ComposerNotice
                tone="info"
                body={t("composer.voice.languageNotice", { size: format.fileSize(whisperModelBytes()) })}
                action={
                  <Button type="button" size="sm" onClick={() => void chooseOtherVoiceLanguage()}>
                    {t("composer.voice.languageNotice.action")}
                  </Button>
                }
                onDismiss={() => {
                  dismissVoiceLanguageNotice();
                  setComposerFocusRequest((current) => current + 1);
                }}
              />
            )}
          </ComposerStackCard>
          <ComposerStackCard when={replyTarget()}>
            {(message) => (
              <ComposerReplyPreview
                message={message()}
                agents={props.agents}
                skills={installedSkills()}
                disabled={voicePhase() === "transcribing"}
                onCancel={() => updateCurrentDraft({ replyToMessageId: null })}
              />
            )}
          </ComposerStackCard>
          <ComposerStackCard when={providerUpdateRequired()}>
            {(status) => (
              <ComposerUpdateNotice
                provider={status().id}
                onUpdate={
                  props.providerRuntimeStatuses?.[status().id]?.availableVersion ? props.onDownloadProvider : undefined
                }
                updating={
                  props.providerRuntimeStatuses?.[status().id]?.phase === "downloading" ||
                  props.providerRuntimeStatuses?.[status().id]?.phase === "finishing"
                }
              />
            )}
          </ComposerStackCard>
          <ComposerStackCard when={signInRequired()?.id}>
            {(shown) => <SignInCard provider={shown()} />}
          </ComposerStackCard>
          <ComposerStackCard when={usageNotice()}>
            {(spent) => (
              <ComposerUsageLimitNotice
                provider={spent().provider}
                resetsAt={spent().resetsAt}
                onCredits={spent().onCredits}
                onDismiss={() => {
                  const account = usageNoticeAccount();
                  const chat = currentChatConversationKey() ?? "";
                  const window = spent().key;
                  setDismissedUsageLimits((state) => {
                    state[account] = { ...state[account], [chat]: window };
                  });
                  setComposerFocusRequest((current) => current + 1);
                }}
              />
            )}
          </ComposerStackCard>
          <Show when={compaction()?.id} keyed>
            {(id) => (
              <ComposerCompactionNotice
                startedAt={compaction()?.startedAt ?? 0}
                expectedMs={compaction()?.expectedMs}
                status={compaction()?.status}
                reason={compaction()?.reason}
                onDone={() =>
                  setDismissedCompactions((current) => ({ ...current, [currentChatConversationKey() ?? ""]: id }))
                }
              />
            )}
          </Show>
          <ComposerStackCard
            when={
              currentChatError() &&
              currentChatError() !== providerUpdateRequired()?.message &&
              !errorInChat(currentChatError() ?? "")
                ? currentChatError()
                : null
            }
          >
            {(message) => (
              <ComposerErrorBanner
                message={message()}
                title={currentChatErrorRun() ?? undefined}
                tone={chatErrorTone()}
                reference={currentChatErrorReference()}
                conversationKey={currentChatConversationKey()}
                onDismiss={() => {
                  dismissCurrentChatErrors();
                  setComposerFocusRequest((current) => current + 1);
                }}
                action={errorBannerAction()}
              />
            )}
          </ComposerStackCard>
        </div>
        <Show when={!channel && props.agent}>
          {(agent) => {
            const effortOptions = createMemo(() => {
              const option = findModelOption(
                props.modelOptions,
                props.agentStatus?.providers,
                settingsProvider(),
                settingsModel(),
              );
              if (!option || option.reasoningEffortConfigurable === false) return [];
              return option.supportedReasoningEfforts.map((id) => ({
                id,
                name: reasoningLabel(id, t),
              }));
            });
            return (
              <div class="simple-composer-runtime-bar">
                <Show
                  when={settingsReady()}
                  fallback={
                    <>
                      <Skeleton class="simple-composer-runtime-skeleton simple-composer-model-skeleton" />
                      <Skeleton class="simple-composer-runtime-skeleton simple-composer-effort-skeleton" />
                    </>
                  }
                >
                  <ProviderModelPicker
                    provider={settingsProvider()}
                    foreignProvider={foreignProvider(agent().provider)}
                    value={settingsModel()}
                    reasoningEffort={settingsReasoning()}
                    separateEffortControl={effortOptions().length > 0}
                    defaultModels={appDefaultModels(modelDefaults())}
                    modelOptions={props.modelOptions}
                    agentStatus={props.agentStatus}
                    runtimeStatuses={props.providerRuntimeStatuses}
                    customProviders={props.customProviders}
                    customAgents={props.customAgents}
                    onDownloadProvider={props.onDownloadProvider}
                    onCancelProviderDownload={props.onCancelProviderDownload}
                    onConnectProvider={props.onConnectProvider}
                    canConnectProvider={props.canConnectProvider}
                    onManageProviders={props.onManageProviders}
                    onOpen={localEndpoints.refreshLocalModels}
                    disabledReason={t("conversation.header.modelsUnavailable")}
                    accountChoice={true}
                    providerAccountId={agentNextProviderAccountId(agent())}
                    workspaceOnly={workspaceAccessEnforced(agent())}
                    accountUsage={props.accountUsage}
                    onChange={(model, provider, accountId, effort) =>
                      void selectAndConfirmModel(model, provider, accountId, effort)
                    }
                    onReasoningEffortChange={(effort) => void selectAndConfirmReasoning(effort)}
                    fastMode={fastMode()}
                    ultrafast={ultrafast()}
                    onFastModeChange={fastModeChange()}
                  />
                  <Show when={effortOptions().length > 0}>
                    <Select<{ id: AgentReasoningEffort; name: string }>
                      class="simple-effort-select"
                      options={effortOptions()}
                      optionValue="id"
                      optionTextValue="name"
                      value={
                        effortOptions().find((option) => option.id === settingsReasoning()) ??
                        effortOptions()[0] ??
                        null
                      }
                      onChange={(option) => {
                        if (option && option.id !== settingsReasoning()) void selectAndConfirmReasoning(option.id);
                      }}
                      itemComponent={(item) => <SelectItem item={item.item}>{item.item.rawValue.name}</SelectItem>}
                    >
                      <SelectTrigger
                        size="sm"
                        indicator="chevron"
                        class="simple-effort-trigger"
                        aria-label={t("provider.picker.effortLabel")}
                      >
                        <SelectValue<{ id: AgentReasoningEffort; name: string }>>
                          {(state) => state.selectedOption()?.name ?? reasoningLabel(settingsReasoning(), t)}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectContent />
                    </Select>
                  </Show>
                </Show>
                <BuilderLocationSelect
                  class="simple-effort-select"
                  triggerClass="simple-effort-trigger"
                  value={builderLocation()}
                  computerName={otherComputerName()}
                  onChange={(location) => void changeBuilderLocation(location)}
                />
              </div>
            );
          }}
        </Show>
        <div
          ref={composerResize.ref}
          class="composer"
          data-compact={composerResize.expanded() ? undefined : ""}
          data-has-attachments={composerAttachmentRow() ? "" : undefined}
          onPointerDown={(event) => {
            if (!(event.target instanceof Element)) return;
            if (event.target.closest("button, .composer-editor-surface, .ui-action-menu, .image-lightbox")) return;
            event.preventDefault();
            setComposerFocusRequest((current) => current + 1);
          }}
        >
          <ComposerAttachmentRow
            attachments={rowDraftAttachments()}
            pending={currentPastePreviews()}
            uploads={uploadFiles()}
            onRemoveUpload={removeUpload}
            onRetryUpload={retryUpload}
            removeDisabled={voicePhase() === "transcribing" || savePending()}
            onRemove={(attachment) => removeAttachment(attachment.id)}
            macWindowControls={props.platform === "darwin"}
          />
          <div class="composer-input-label">
            <ComposerEditor
              agentId={props.agent?.id}
              agents={props.mentionAgents ?? props.agents}
              everyoneMention={Boolean(channel) && (props.mentionAgents ?? props.agents).length > 1}
              skills={installedSkills()}
              skillsLoadFailed={installedSkillsLoadFailed()}
              mcpServers={mcpServers()}
              attachments={currentDraft().attachments}
              value={currentDraft().text}
              disabled={submitting() || voicePhase() === "transcribing" || editorLocked() || savePending()}
              placeholder={
                !agentReady()
                  ? props.agentsConnecting
                    ? t("common.connecting")
                    : t("composer.placeholder.cliSetup")
                  : replyTarget()
                    ? t("composer.placeholder.reply")
                    : composerAnswersPrompt()
                      ? t("composer.placeholder.answer")
                      : messageLabel()
              }
              ariaLabel={channel ? t("channel.composer.label") : messageLabel()}
              focusRequest={composerFocusRequest()}
              skillPickerRequest={skillPickerRequest()}
              quoteRequest={quoteRequest()}
              onOpenQuote={openQuote}
              browserTabs={taggableBrowserTabs()}
              threads={taggableThreads()}
              onSearchThreads={props.onSearchThreads}
              onOpenTag={openTaggedReference}
              onValueChange={(text) => {
                noteComposerEdit();
                updateCurrentDraft({ text });
                updateTeamTyping(text);
              }}
              onSubmit={submitOrRunCommand}
              commands={editingDeliveryId() ? [] : commands()}
              onSteer={steerOnTab()}
              sendShortcut={deviceSendShortcut(props.platform)}
              dictation={{
                text: voiceLiveText(),
                final: voicePhase() === "transcribing" || Boolean(currentPausedDictation()),
              }}
              onCommitDictation={commitComposerDictation}
              onPasteFiles={(files, selection, text) => pasteFiles(files, selection, undefined, text)}
              onCopyAttachments={(clipboard, text, attachments, remaining) => {
                const copied = copyComposerSelection(clipboard, text, attachments);
                if (remaining !== undefined) releaseCutAttachments(attachments, remaining, copied);
              }}
              onPasteAttachments={(clipboard, selection) => {
                const copy = readComposerCopy(clipboard);
                return copy ? pasteFiles(copy.files, selection, copy) : undefined;
              }}
              onOpenAttachment={(attachment) =>
                canPreviewAttachment(attachment)
                  ? void previewAttachment(attachment)
                  : attachmentAction(attachment, "open")
              }
            />
          </div>
          <div class="composer-toolbar">
            <Input
              ref={setAttachmentPickerElement}
              type="file"
              multiple
              hidden
              tabindex={-1}
              data-marion-attachment-picker="true"
            />
            <ComposerAddMenu
              open={showComposerActions()}
              onOpenChange={setShowComposerActions}
              disabled={
                attachmentBusy() || submitting() || voicePhase() === "transcribing" || !agentReady() || savePending()
              }
              attachDisabled={attachmentBusy()}
              onAttach={openAttachmentPicker}
              onScreenshots={screenshotsAvailable() ? () => void openScreenshotPicker() : undefined}
              screenshotsShortcut={screenshotShortcutLabel()}
              onPickSkill={pickSkill()}
              onTeach={teachTask()}
              onSideQuestion={askSideQuestion()}
              onVoice={openVoiceConversation()}
              moveToChat={moveToChatMenu()}
              newChat={newChatMenuItem()}
            />
            <ScreenshotPicker
              open={screenshotPickerOpen()}
              onOpenChange={setScreenshotPickerOpen}
              port={screenshotsPort()}
              shortcutLabel={screenshotShortcutLabel()}
              isShortcut={isScreenshotShortcut}
              onAttach={attachScreenshot}
            />
            <div class="composer-primary-actions">
              <Show when={contextUsageView(context())}>
                {(usage) => (
                  <ContextUsageMeter newChat={newChat()} compact={props.onCompactAgentContext} usage={usage()} />
                )}
              </Show>
              <Show when={voiceAvailable()} fallback={<SendControl />}>
                <ComposerVoiceControls
                  phase={voicePhase()}
                  levels={voiceLevels()}
                  elapsedSeconds={voiceElapsedSeconds()}
                  modelProgress={voiceModelProgress()}
                  blocked={!(props.agent || channel) || !agentReady() || threadVoiceBusy()}
                  onStart={() => void startVoiceRecording()}
                  onCancel={cancelVoiceRecording}
                  onFinish={stopVoiceRecording}
                  onSend={threadVoiceBusy() ? () => {} : sendFromButton}
                  send={<SendControl />}
                  menu={voiceMenu()}
                />
              </Show>
            </div>
          </div>
        </div>
      </div>
    );
  }
}

function openWaitItems(waits: readonly AgentWait[], queue: QueueSnapshot | undefined): OpenWaitItem[] {
  const pending = new Set(
    queue?.deliveries
      .filter(
        (delivery) => delivery.status === "queued" || delivery.status === "starting" || delivery.status === "running",
      )
      .map((delivery) => delivery.id),
  );
  return waits.map((wait) => ({
    id: wait.id,
    note: wait.note,
    request: wait.requestText,
    openedAt: wait.createdAt,
    state: wait.wakeDeliveryId && pending.has(wait.wakeDeliveryId) ? "resuming" : wait.wokenAt ? "woken" : "waiting",
  }));
}

const QueuePanel = lazy(() =>
  import("@marion/ui/features/conversation/QueuePanel").then((module) => ({ default: module.QueuePanel })),
);

function whisperModelBytes(): number {
  return (
    VOICE_MODELS.flatMap((model) => (model.kind === "local" && model.id === "whisper-turbo" ? [model.bytes] : []))[0] ??
    0
  );
}
