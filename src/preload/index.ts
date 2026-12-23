import { followsSelectedComputer } from "@marion/contracts/computer-routing";
import { ATTACHMENT_LIMITS } from "@marion/contracts/input-limits";
import type { ComputerPhoneAccess } from "@marion/contracts/ipc";
import {
  type AgentIpcRequest,
  type AttachmentImportEvent,
  decodeAgentAdminSettings,
  decodeAgentBackupModelSettings,
  decodeAgentBrowserProfile,
  decodeAgentBuiltinMemorySettings,
  decodeAgentDefaultsOverview,
  decodeAgentExclusionChangeFromMain,
  decodeAgentFastModeSettings,
  decodeAgentFolderBrowse,
  decodeAgentFolderChangeFromMain,
  decodeAgentFolderListFromMain,
  decodeAgentImportPreview,
  decodeAgentImportResult,
  decodeAgentInstructionsFileFromMain,
  decodeAgentNewChatSettings,
  decodeAgentPlanCardSettings,
  decodeAgentProfileDraft,
  decodeBrowserProfileList,
  decodeBrowserProfileSummary,
  decodeBrowserProxySummary,
  decodeBrowserTabProfiles,
  decodeCacheExpiryCompactionSetting,
  decodeChannel,
  decodeChannelFolderChangeFromMain,
  decodeChannelFolderListFromMain,
  decodeChannelMemories,
  decodeChannelMemory,
  decodeChannelPage,
  decodeChannelRoutine,
  decodeChannelRoutineRun,
  decodeChannelRoutineRuns,
  decodeChannelRoutines,
  decodeChannelSummaries,
  decodeClaudeCompactWindowSetting,
  decodeClaudeUserSetupSetting,
  decodeGeminiBatchKeyStatus,
  decodeGeminiReserveSetting,
  decodeHermesImportPreview,
  decodeHermesImportResult,
  decodeHostAgentMemoryLimit,
  decodeHostBrowsingMemory,
  decodeHostMemoryReview,
  decodeHostPersonality,
  decodeHostRemoteChatContent,
  decodeHostSkillLearning,
  decodeHostTimezoneSettings,
  decodeHostTurnLimits,
  decodeInstanceExportResult,
  decodeInstanceTransferPreview,
  decodeInstanceTransferResult,
  decodeInstanceTransferSummary,
  decodeLibraryFoldersSnapshot,
  decodeMachineAlertSettings,
  decodeMcpAccessSnapshot,
  decodeMcpServerConfigs,
  decodeMcpSignInAppState,
  decodeMcpSignInRelayPage,
  decodeMcpSignInStates,
  decodeMcpTestResult,
  decodeMediaApprovalRead,
  decodeOptionalBrowserComputerSharing,
  decodeOptionalBrowserProxyList,
  decodeOptionalLibraryFoldersSnapshot,
  decodeOptionalMachineMetrics,
  decodeOptionalStorageDisk,
  decodeOptionalStorageUsage,
  decodePromptCacheTtlSetting,
  decodeProviderAccountCodeLoginStart,
  decodeProviderAccountCodeLoginStatus,
  decodeProviderEnvironment,
  decodeProviderModelVisibility,
  decodeProviderRuntimeDownload,
  decodeRegistryEntries,
  decodeRegistryInstallations,
  decodeRegistryInstallResult,
  decodeRegistryOperations,
  decodeRemoteChatContentChange,
  decodeRemovableRuntimes,
  decodeSaveAgentProfileResult,
  decodeWorkspaceDirectory,
  type EventEndpoint,
  type GroupApi,
  groupApiMethodName,
  type ImportAttachmentsInput,
  IPC_ENDPOINTS,
  type IpcEndpointGroup,
  LOCAL_SERVER_ID,
  type MarionDesktopApi,
  type RequestEndpoint,
  type ServerScope,
  type Untyped,
} from "@marion/contracts/ipc";
import { decodeBotMovePlan, decodeComputerEvent, decodeComputersOverview } from "@marion/contracts/ipc-computers";
import {
  decodeAgentWebhookSecret,
  decodeEventActivity,
  decodeEventRoutines,
  decodeEventStatus,
  decodeSaveEventRoutineResult,
  decodeWebhookSecret,
  decodeWebhookTestResult,
} from "@marion/contracts/ipc-events";
import { isPhoneValue, type PhoneValue } from "@marion/contracts/phone-wire";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { decodeChannelCompactAvailability } from "@marion/contracts/team-protocol/channel-compact-availability-v1";
import { contextBridge, ipcRenderer, webUtils } from "electron";
import {
  decodeAccountUsageFromMain,
  decodeAgent,
  decodeAgentAnalyticsFromMain,
  decodeAgentHostSettingsFromMain,
  decodeAgentModels,
  decodeAgentNotificationLevelsFromMain,
  decodeAgentRuntimeSnapshot,
  decodeAgentSessionSettingsFromMain,
  decodeAgentStatusFromMain,
  decodeAgents,
  decodeAutomationRunCommand,
  decodeDuplicateAgentResultFromMain,
  decodeExternalSessionContinueResult,
  decodeExternalSessionList,
  decodeExternalSessionThread,
  decodeExternalSessionTranscript,
  decodeHiddenAgentsFromMain,
  decodeHostAnalyticsFromMain,
  decodeMemories,
  decodeMemory,
  decodeMemorySelection,
  decodeOptionalMemorySelection,
  decodePendingPrompts,
  decodeProviderApiKeyState,
  decodeProviderCodeLoginStart,
  decodeProviderUsageResetOutcomeFromMain,
  decodeProviderUsageResetsFromMain,
  decodeQuitShortcutHint,
  decodeRoutine,
  decodeRoutineCalendar,
  decodeRoutineFeed,
  decodeRoutineRun,
  decodeRoutineRuns,
  decodeRoutines,
  decodeSessionList,
  decodeSidebarLayout,
  decodeSidebarPinsFromMain,
  decodeSideQuestionAnswer,
  decodeTables,
} from "./agent-decoding";
import {
  decodeAgentDockAction,
  decodeAgentDockDisplays,
  decodeAgentDockOffset,
  decodeAgentDockPresentation,
} from "./agent-dock-decoding";
import { decodeScopedAgentEvent } from "./agent-event-decoding";
import {
  decodeAgentDefaults,
  decodeAgentImportSkill,
  decodeAgentMemoryLimitPreference,
  decodeAppAppearancePreference,
  decodeAppBehaviorPreference,
  decodeAppInfo,
  decodeAppInterfaceSizePreference,
  decodeAppLanguagePreference,
  decodeAppLogoColorPreference,
  decodeApprovalAutomationPreference,
  decodeAppSetupState,
  decodeBitwardenConnectorStatus,
  decodeBusyMessageModePreference,
  decodeChatWindowTargets,
  decodeCustomAgentCheckResult,
  decodeCustomAgentResult,
  decodeCustomAgents,
  decodeCustomAgentUsage,
  decodeCustomProviderResult,
  decodeCustomProviders,
  decodeDetectedAcpAgents,
  decodeDetectedModelServers,
  decodeDiscoverModelsResult,
  decodeEditCommandRequest,
  decodeExportResult,
  decodeExternalLinkBrowserOrNull,
  decodeExternalLinkBrowsers,
  decodeExternalLinkFallback,
  decodeExternalLinkPreference,
  decodeFullAccessPreference,
  decodeGitHubConnectorRepositories,
  decodeGitHubConnectorStatus,
  decodeGmailConnectorStatus,
  decodeInstalledFonts,
  decodeLinkAccountStatus,
  decodeModelDefaults,
  decodeNotificationOpenedEvent,
  decodeNotificationPreference,
  decodeOnePasswordConnectorStatus,
  decodeOwnerProfile,
  decodePendingListing,
  decodeProviderDetectionSettings,
  decodeReaderMemberId,
  decodeSentMessageStats,
  decodeSpeechAudio,
  decodeSpeechModelStatus,
  decodeSpeechSettings,
  decodeStoppedBuilderCount,
  decodeUniversalMemoriesSnapshot,
  decodeUniversalSkillsSnapshot,
  decodeUpdatePreference,
  decodeUpdateStatus,
  decodeVoiceLiveEvent,
  decodeVoiceLiveSession,
  decodeVoiceModelStatus,
  decodeVoiceModelStatuses,
  decodeVoiceServerProbe,
  decodeVoiceServerSettings,
  decodeVoiceSettings,
  decodeVoiceSettingsState,
  decodeVoiceStream,
  decodeVoiceStreamTranscript,
  decodeVoiceTranscriptionResult,
  decodeVoid,
  decodeWorkflowNotificationOpenedEvent,
} from "./app-decoding";
import { decodeBackgroundProcesses } from "./background-process-decoding";
import { decodeBillingOverview } from "./billing-decoding";
import {
  decodeBrowserBounds,
  decodeBrowserControlState,
  decodeBrowserDisplayState,
  decodeBrowserPictureInPictureEvent,
  decodeBrowserPreviewFromMain,
  decodeBrowserTab,
  decodeBrowserTabs,
  decodeBrowserTeachSteps,
  decodeBrowserWindowEvent,
  decodeBrowserWindowModel,
  decodeBrowserWindowModelUpdate,
} from "./browser-decoding";
import {
  decodeBrowserDockAction,
  decodeBrowserDockPresentation,
  decodeBrowserDockShown,
} from "./browser-dock-decoding";
import { clipboardFiles } from "./clipboard-files";
import {
  decodeComputerUseHighlightPlacement,
  decodeComputerUsePermissionApp,
  decodeComputerUseState,
} from "./computer-use-decoding";
import {
  decodeActiveQueues,
  decodeAgentTask,
  decodeAgentTaskReadState,
  decodeAgentTaskReadStates,
  decodeAgentTasks,
  decodeArchivedAgentTasks,
  decodeAttachment,
  decodeAttachmentImportProgress,
  decodeAttachments,
  decodeConversation,
  decodeConversationFileSearchPage,
  decodeConversationPageFromMain,
  decodeConversationSearchPageFromMain,
  decodeFilePreview,
  decodeOptionalFilePreviewPageUrl,
  decodePendingApproval,
  decodePinnedMessages,
  decodeQueue,
  decodeReadState,
  decodeReadStates,
  decodeReceipt,
  decodeTaskConversation,
  decodeTaskPage,
  decodeTaskWindow,
  decodeWaits,
  decodeWithdrawFeedbackResult,
} from "./conversation-decoding";
import {
  decodeCrmActivityPage,
  decodeCrmApplyResult,
  decodeCrmCustomerPage,
  decodeCrmOverview,
  decodeCrmPaymentPage,
  decodeCrmSettings,
} from "./crm-decoding";
import {
  decodeDynamicIslandAction,
  decodeDynamicIslandGeometry,
  decodeDynamicIslandPreference,
  decodeDynamicIslandPresentation,
} from "./dynamic-island-decoding";
import {
  decodeLearnFromChatResult,
  decodeLearningOverview,
  decodeLearningResult,
  decodeLearningSettings,
} from "./learning-decoding";
import {
  decodeLinuxComputerAgentView,
  decodeLinuxComputerFrame,
  decodeLinuxComputerOverview,
} from "./linux-computer-decoding";
import { decodeLocalMemorySnapshot, decodeWorkloadSettings } from "./local-memory-decoding";
import {
  decodeLocalSigningSetupResult,
  decodeLocalSigningStatus,
  decodeLocalSigningStep,
  decodeMacAccessResult,
  decodeMacAccessState,
  decodeMacAutomationResults,
  decodeMacPermissionHealth,
} from "./mac-automation-decoding";
import { decodeMarionCodeStatus, decodeOptionalFolderPath } from "./marion-code-decoding";
import { decodeMarionImportPreview, decodeMarionImportResult } from "./marion-import-decoding";
import { decodeConnectivityNotice, decodeMarionLifeState, decodeMarionLifeTestResult } from "./marion-life-decoding";
import {
  decodeMarionStatsAgentDetail,
  decodeMarionStatsImportResult,
  decodeMarionStatsSummary,
  decodeMarionStatsWrapped,
} from "./marion-stats-decoding";
import { decodeGatewayPlaces, decodeGatewayTestResult, decodeGatewayViews } from "./messaging-gateways-decoding";
import { decodeMission, decodeMissionList } from "./mission-decoding";
import {
  decodePasswordManagerChange,
  decodePasswordManagerResponse,
  decodePasswordManagerResponses,
} from "./password-manager-decoding";
import {
  decodePhoneAccessStatus,
  decodePhoneAlertSettings,
  decodePhonePushKey,
  decodeUrgentAlertReport,
} from "./phone-access-decoding";
import { decodeProviderRuntimeSnapshot } from "./provider-runtime";
import { decodeRecentScreenshotList } from "./screenshot-decoding";
import {
  decodeGithubSkillSourceFromMain,
  decodeInstalledSkill,
  decodeInstalledSkillsFromMain,
  decodeNullablePluginCatalog,
  decodeSkillDetail,
  decodeSkillDetails,
} from "./skills-decoding";
import {
  decodeTaskTeachDraft,
  decodeTaskTeachRepaired,
  decodeTaskTeachRunProgress,
  decodeTaskTeachSaved,
  decodeTaskTeachState,
  decodeTaskTeachSurfaces,
} from "./task-teach-decoding";
import { decodeVaultCodes, decodeVaultImportResult, decodeVaultSecret, decodeVaultState } from "./vault-decoding";
import { decodeWebhookRelayStatus } from "./webhook-relay-decoding";
import {
  decodeWorkflowDetail,
  decodeWorkflowFileSaveResult,
  decodeWorkflowFoldersSnapshotFromMain,
  decodeWorkflowGitHubCatalog,
  decodeWorkflowGitHubHistory,
  decodeWorkflowGitHubOptions,
  decodeWorkflowGraph,
  decodeWorkflowMediaCatalog,
  decodeWorkflowMediaCredits,
  decodeWorkflowMediaPrice,
  decodeWorkflowMediaProviders,
  decodeWorkflowPictureId,
  decodeWorkflowRunDetail,
  decodeWorkflowRunPage,
  decodeWorkflowSaveResult,
  decodeWorkflowStep,
  decodeWorkflowStepSettings,
  decodeWorkflowSummaries,
  decodeWorkflowSummary,
  decodeWorkflowVersions,
  decodeWorkflowWebhookSecret,
} from "./workflow-decoding";

const attachmentImportListeners = new Set<(event: AttachmentImportEvent) => void>();
let selectedServerId: string = LOCAL_SERVER_ID;

function selectComputer(computerId: string): void {
  selectedServerId = computerId;
}

function phoneAccessOn(computerId: string): ComputerPhoneAccess {
  const { phoneAccess } = IPC_ENDPOINTS;
  const call = (channel: string, payload: PhoneValue) =>
    ipcRenderer
      .invoke(IPC_ENDPOINTS.computers.call.channel, { computerId, channel, payload })
      .then(decodePhoneAccessStatus);
  return {
    getStatus: () => call(phoneAccess.getStatus.channel, undefined),
    setEnabled: ({ enabled }) => call(phoneAccess.setEnabled.channel, { enabled }),
    linkTailscale: () => call(phoneAccess.linkTailscale.channel, undefined),
    resetPairing: () => call(phoneAccess.resetPairing.channel, undefined),
  };
}

function decodeForwardedValue(value: unknown): PhoneValue {
  if (!isPhoneValue(value)) throw new Error("The other computer sent a value that cannot be read.");
  return value;
}

function invokeOn(serverId: string, channel: string, args: readonly unknown[]): Promise<PhoneValue> {
  if (serverId === LOCAL_SERVER_ID || !followsSelectedComputer(channel)) return ipcRenderer.invoke(channel, ...args);
  return ipcRenderer.invoke(IPC_ENDPOINTS.computers.call.channel, { computerId: serverId, channel, payload: args[0] });
}

function invokeScoped(channel: string, { serverId, payload }: AgentIpcRequest<unknown>): Promise<PhoneValue> {
  const remote = serverId !== LOCAL_SERVER_ID && followsSelectedComputer(channel);
  return invokeOn(serverId, channel, [{ serverId: remote ? LOCAL_SERVER_ID : serverId, payload }]);
}

function invokeAgentForServer<Input, Result>(
  serverId: string,
  endpoint: RequestEndpoint<string, AgentIpcRequest<Input>, Result>,
  payload: NoInfer<Input>,
  decode: (value: unknown) => NoInfer<Result>,
): Promise<Result> {
  const request: AgentIpcRequest<Input> = { serverId, payload };
  return invokeScoped(endpoint.channel, request).then(decode);
}

type ForwardedListener = (computerId: string, value: unknown) => void;
const forwardedListeners = new Map<string, Set<ForwardedListener>>();

function listenToComputers(channel: string, listener: ForwardedListener): () => void {
  const listeners = forwardedListeners.get(channel) ?? new Set();
  forwardedListeners.set(channel, listeners);
  listeners.add(listener);
  return () => listeners.delete(listener);
}

ipcRenderer.on(IPC_ENDPOINTS.computers.forwarded.channel, (_event, value: unknown) => {
  const forwarded = decodeComputerEvent(value);
  if (forwarded === null) return;
  for (const listener of [...(forwardedListeners.get(forwarded.channel) ?? [])])
    listener(forwarded.computerId, forwarded.args[0]);
});

function listen(endpoint: EventEndpoint, onValue: (value: unknown) => void): () => void {
  const { channel } = endpoint;
  const carriesServerId = channel === IPC_ENDPOINTS.agent.scopedEvent.channel;
  const follows = followsSelectedComputer(channel);
  const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
    if (!follows || carriesServerId || selectedServerId === LOCAL_SERVER_ID) onValue(value);
  };
  ipcRenderer.on(channel, handler);
  const stopForwarded = follows
    ? listenToComputers(channel, (computerId, value) => {
        if (carriesServerId) onValue(isDynamicRecord(value) ? { ...value, serverId: computerId } : value);
        else if (computerId === selectedServerId) onValue(value);
      })
    : null;
  return () => {
    ipcRenderer.removeListener(channel, handler);
    stopForwarded?.();
  };
}

interface DroppingDecoder<Payload> {
  readonly drop: (value: unknown) => Payload | null;
}

function dropInvalid<Payload>(decode: (value: unknown) => Payload | null): DroppingDecoder<Payload> {
  return { drop: decode };
}

type DecoderFor<Endpoint> =
  Endpoint extends RequestEndpoint<string, infer Payload, infer Result>
    ? [Payload] extends [Untyped]
      ? never
      : (value: unknown) => Result
    : Endpoint extends EventEndpoint<string, infer Payload>
      ? ((value: unknown) => Payload) | DroppingDecoder<Payload>
      : never;

type GroupDecoders<Group extends IpcEndpointGroup> = { -readonly [Key in keyof Group]: DecoderFor<Group[Key]> };

type BridgeDecoder = ((value: unknown) => unknown) | DroppingDecoder<unknown>;
type BridgeMethod = (...args: never[]) => Promise<unknown> | (() => void);

function bridgeGroup<Group extends IpcEndpointGroup>(
  group: Group,
  decoders: NoInfer<GroupDecoders<Group>>,
): GroupApi<Group>;
function bridgeGroup(group: IpcEndpointGroup, decoders: Readonly<Record<string, BridgeDecoder | undefined>>): object {
  for (const key of Object.keys(decoders)) {
    if (!Object.hasOwn(group, key)) throw new Error(`The preload has a decoder for no endpoint: ${key}.`);
  }
  const api: Record<string, BridgeMethod> = {};
  for (const [key, endpoint] of Object.entries(group)) {
    const decode = decoders[key];
    if (decode === undefined) throw new Error(`The preload has no decoder for ${endpoint.channel}.`);
    const name = groupApiMethodName(key, endpoint);
    if (Object.hasOwn(api, name)) throw new Error(`The preload has two methods named ${name}.`);
    if (endpoint.kind === "request") {
      if (typeof decode !== "function") throw new Error(`The preload cannot drop the result of ${endpoint.channel}.`);
      const { scope } = endpoint;
      api[name] =
        scope === undefined
          ? (...args: unknown[]) => invokeOn(selectedServerId, endpoint.channel, args.slice(0, 1)).then(decode)
          : (...args: unknown[]) => invokeScoped(endpoint.channel, scopedRequest(scope, args)).then(decode);
    } else if (typeof decode === "function") {
      api[name] = (listener: (payload: unknown) => void) => listen(endpoint, (value) => listener(decode(value)));
    } else {
      api[name] = (listener: (payload: unknown) => void) =>
        listen(endpoint, (value) => {
          const payload = decode.drop(value);
          if (payload !== null) listener(payload);
        });
    }
  }
  return api;
}

function scopedRequest(scope: ServerScope, args: readonly unknown[]): AgentIpcRequest<unknown> {
  const [payload, server] = scope === "empty" ? [null, args[0]] : [args[0], args[1]];
  return { serverId: typeof server === "string" ? server : selectedServerId, payload };
}

function emitAttachmentImport(event: AttachmentImportEvent): void {
  for (const listener of attachmentImportListeners) listener(event);
}

const attachmentImportFiles = new Map<string, { serverId: string; files: NamedFile[] }>();

interface NamedFile {
  file: File;
  name: string;
}

listen(IPC_ENDPOINTS.attachmentImports.importProgress, (value) => {
  const progress = decodeAttachmentImportProgress(value);
  if (attachmentImportFiles.has(progress.requestId)) emitAttachmentImport({ type: "progress", ...progress });
});

async function importFiles(files: File[]): Promise<void> {
  if (files.length === 0) return;
  const serverId = selectedServerId;
  const named = files.map((file) => ({ file, name: file.name || `pasted-${Date.now()}.png` }));
  const fits = ({ file }: NamedFile) => file.size <= ATTACHMENT_LIMITS.fileBytes;
  const fitting = named.filter(fits);
  const tooLarge = named.filter((file) => !fits(file));
  const overLimit = fitting.reduce((sum, { file }) => sum + file.size, 0) > ATTACHMENT_LIMITS.totalBytes;
  if (overLimit) {
    await runAttachmentImport(crypto.randomUUID(), serverId, named, false);
    return;
  }
  const imports = fitting.map((file) => runAttachmentImport(crypto.randomUUID(), serverId, [file], true));
  if (tooLarge.length > 0)
    imports.push(runAttachmentImport(crypto.randomUUID(), serverId, tooLarge, false, Promise.all(imports)));
  await Promise.all(imports);
}

async function runAttachmentImport(
  requestId: string,
  serverId: string,
  named: NamedFile[],
  retryable: boolean,
  reportAfter: Promise<unknown> = Promise.resolve(),
): Promise<void> {
  if (retryable) attachmentImportFiles.set(requestId, { serverId, files: named });
  emitAttachmentImport({
    type: "started",
    requestId,
    serverId,
    files: retryable ? named.map(({ file, name }) => ({ name, size: file.size })) : [],
  });
  try {
    const input: ImportAttachmentsInput = { paths: [], data: [], requestId };
    for (const { file, name } of named) {
      const path = serverId === LOCAL_SERVER_ID ? webUtils.getPathForFile(file) : "";
      if (path) input.paths.push(path);
      else {
        input.data.push({
          name,
          mimeType: file.type,
          bytes: new Uint8Array(await file.arrayBuffer()),
        });
      }
    }
    const attachments = await invokeAgentForServer(
      serverId,
      IPC_ENDPOINTS.attachmentImports.importAttachments,
      input,
      decodeAttachments,
    );
    attachmentImportFiles.delete(requestId);
    emitAttachmentImport({ type: "completed", requestId, serverId, attachments });
  } catch (error) {
    await reportAfter;
    emitAttachmentImport({
      type: "error",
      requestId,
      serverId,
      message: error instanceof Error ? error.message : String(error),
    });
  }
}

function isConversationDropTarget(target: EventTarget | null): boolean {
  const conversation = document.querySelector(".conversation-panel");
  return target instanceof Node && Boolean(conversation?.contains(target));
}

window.addEventListener("dragover", (event) => {
  if (!isConversationDropTarget(event.target)) return;
  if ([...(event.dataTransfer?.items ?? [])].some((item) => item.kind === "file")) {
    event.preventDefault();
  }
});
window.addEventListener("drop", (event) => {
  if (!isConversationDropTarget(event.target)) return;
  const files = [...(event.dataTransfer?.files ?? [])];
  if (!files.length) return;
  event.preventDefault();
  void importFiles(files);
});
window.addEventListener("paste", (event) => {
  const files = clipboardFiles(event.clipboardData);
  if (files.length) {
    event.preventDefault();
    void importFiles(files);
  }
});
window.addEventListener("change", (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.dataset.marionAttachmentPicker !== "true") return;
  void importFiles([...(input.files ?? [])]);
});

const agentGroup = bridgeGroup(IPC_ENDPOINTS.agent, {
  getStatus: decodeAgentStatusFromMain,
  getRuntimeSnapshot: decodeAgentRuntimeSnapshot,
  getHostAnalytics: decodeHostAnalyticsFromMain,
  getAnalytics: decodeAgentAnalyticsFromMain,
  getUsage: decodeAccountUsageFromMain,
  listModels: decodeAgentModels,
  listAgents: decodeAgents,
  readAgentSessionSettings: decodeAgentSessionSettingsFromMain,
  setAgentSessionSetting: decodeAgentSessionSettingsFromMain,
  resetAgentSessionSetting: decodeAgentSessionSettingsFromMain,
  listHiddenAgents: decodeHiddenAgentsFromMain,
  setAgentHidden: decodeHiddenAgentsFromMain,
  listAgentNotificationLevels: decodeAgentNotificationLevelsFromMain,
  setAgentNotificationLevel: decodeAgentNotificationLevelsFromMain,
  setServerNotificationLevel: decodeAgentNotificationLevelsFromMain,
  listInstalledSkills: decodeInstalledSkillsFromMain,
  listChannels: decodeChannelSummaries,
  readChannel: decodeChannelPage,
  channelCommand: decodeChannel,
  deleteChannel: decodeVoid,
  deleteChannelMessage: decodeVoid,
  setChannelImage: decodeChannel,
  clearChannelContext: decodeVoid,
  deleteChannelHistory: decodeVoid,
  compactChannelContext: decodeVoid,
  channelCompactAvailability: decodeChannelCompactAvailability,
  getSidebarLayout: decodeSidebarLayout,
  mutateSidebarLayout: decodeSidebarLayout,
  getSidebarPins: decodeSidebarPinsFromMain,
  setSidebarPins: decodeSidebarPinsFromMain,
  seedSidebarPins: decodeSidebarPinsFromMain,
  generateProfile: decodeAgentProfileDraft,
  saveProfile: decodeSaveAgentProfileResult,
  askSideQuestion: decodeSideQuestionAnswer,
  createAgent: decodeAgent,
  duplicateAgent: decodeDuplicateAgentResultFromMain,
  updateAgent: decodeAgent,
  setAvatar: decodeAgent,
  deleteAgent: decodeVoid,
  readConversation: decodeConversation,
  readConversationPage: decodeConversationPageFromMain,
  searchConversationMessages: decodeConversationSearchPageFromMain,
  openMessageLink: decodeMcpSignInRelayPage,
  pasteMessageLink: decodeVoid,
  cancelMessageLink: decodeVoid,
  searchConversationFiles: decodeConversationFileSearchPage,
  listConversationReads: decodeReadStates,
  markConversationRead: decodeReadState,
  markConversationUnread: decodeReadState,
  sendMessage: decodeReceipt,
  setMessageReaction: decodeVoid,
  deleteConversationMessage: decodeVoid,
  withdrawFeedback: decodeWithdrawFeedbackResult,
  listQueue: decodeQueue,
  listActiveQueues: decodeActiveQueues,
  listWaits: decodeWaits,
  listPinnedMessages: decodePinnedMessages,
  setMessagePinned: decodePinnedMessages,
  cancelWait: decodeVoid,
  listTasks: decodeAgentTasks,
  listArchivedTasks: decodeArchivedAgentTasks,
  readTask: decodeTaskConversation,
  readTaskPage: decodeTaskPage,
  readTaskAround: decodeTaskWindow,
  startTask: decodeAgentTask,
  runQueuedMessageAsTask: decodeAgentTask,
  branchTask: decodeAgentTask,
  stopTask: decodeVoid,
  closeTask: decodeVoid,
  reopenTask: decodeVoid,
  renameTask: decodeVoid,
  deleteTask: decodeVoid,
  listTaskReads: decodeAgentTaskReadStates,
  markTaskRead: decodeAgentTaskReadState,
  acknowledgeFailedTurn: decodeVoid,
  cancelQueuedMessage: decodeVoid,
  steerQueuedMessage: decodeVoid,
  editQueuedMessage: decodeQueue,
  updateQueuedMessage: decodeVoid,
  reorderQueue: decodeVoid,
  setQueuePaused: decodeVoid,
  interrupt: decodeVoid,
  stopBuilderRuns: decodeStoppedBuilderCount,
  clearContext: decodeVoid,
  deleteHistory: decodeVoid,
  compactContext: decodeVoid,
  compactTaskContext: decodeVoid,
  respondToPrompt: decodeVoid,
  respondToApproval: decodeVoid,
  readPendingApproval: decodePendingApproval,
  readMediaApproval: decodeMediaApprovalRead,
  respondToMediaApproval: decodeVoid,
  listPendingPrompts: decodePendingPrompts,
  respondToBrowserSecret: decodeVoid,
  respondToBrowserTakeover: decodeVoid,
  scopedEvent: decodeScopedAgentEvent,
});

const agentFoldersGroup = bridgeGroup(IPC_ENDPOINTS.agentFolders, {
  listAgentFolders: decodeAgentFolderListFromMain,
  chooseAgentFolder: decodeAgentFolderChangeFromMain,
  addAgentFolder: decodeAgentFolderChangeFromMain,
  removeAgentFolder: decodeAgentFolderChangeFromMain,
  chooseAgentExclusion: decodeAgentExclusionChangeFromMain,
  addAgentExclusion: decodeAgentExclusionChangeFromMain,
  removeAgentExclusion: decodeAgentExclusionChangeFromMain,
  browseAgentFolders: decodeAgentFolderBrowse,
});

const marionApi: MarionDesktopApi = {
  ...bridgeGroup(IPC_ENDPOINTS.app, {
    getAppInfo: decodeAppInfo,
    getSetupState: decodeAppSetupState,
    saveSetup: decodeAppSetupState,
    reportRendererTiming: decodeVoid,
    getApprovalAutomation: decodeApprovalAutomationPreference,
    approvalAutomation: decodeApprovalAutomationPreference,
    getFullAccessPreference: decodeFullAccessPreference,
    setFullAccessPreference: decodeFullAccessPreference,
    fullAccessPreference: decodeFullAccessPreference,
    getBusyMessageModePreference: decodeBusyMessageModePreference,
    getAgentDefaults: decodeAgentDefaults,
    getModelDefaults: decodeModelDefaults,
    setModelDefaults: decodeModelDefaults,
    modelDefaults: decodeModelDefaults,
    getUniversalMemories: decodeUniversalMemoriesSnapshot,
    changeUniversalMemories: decodeUniversalMemoriesSnapshot,
    universalMemories: decodeUniversalMemoriesSnapshot,
    getUniversalSkills: decodeUniversalSkillsSnapshot,
    setUniversalSkill: decodeUniversalSkillsSnapshot,
    universalSkills: decodeUniversalSkillsSnapshot,
    getAgentMemoryLimitPreference: decodeAgentMemoryLimitPreference,
    agentMemoryLimitPreference: decodeAgentMemoryLimitPreference,
    getAppBehaviorPreference: decodeAppBehaviorPreference,
    setAppBehaviorPreference: decodeAppBehaviorPreference,
    openLoginItemsSettings: decodeVoid,
    getAppLanguagePreference: decodeAppLanguagePreference,
    setAppLanguagePreference: decodeAppLanguagePreference,
    appLanguagePreference: decodeAppLanguagePreference,
    getAppLogoColorPreference: decodeAppLogoColorPreference,
    setAppLogoColorPreference: decodeAppLogoColorPreference,
    appLogoColorPreference: decodeAppLogoColorPreference,
    getAppAppearancePreference: decodeAppAppearancePreference,
    setAppAppearancePreference: decodeAppAppearancePreference,
    appAppearancePreference: decodeAppAppearancePreference,
    listInstalledFonts: decodeInstalledFonts,
    getAppInterfaceSizePreference: decodeAppInterfaceSizePreference,
    setAppInterfaceSizePreference: decodeAppInterfaceSizePreference,
    appInterfaceSizePreference: decodeAppInterfaceSizePreference,
    openSettings: decodeVoid,
    openUpdateSettings: decodeVoid,
    openExternal: decodeVoid,
    getSentMessageStats: decodeSentMessageStats,
    getReaderMemberId: decodeReaderMemberId,
    openUrl: decodeVoid,
    getExternalLinkPreference: decodeExternalLinkPreference,
    setExternalLinkPreference: decodeExternalLinkPreference,
    listExternalLinkBrowsers: decodeExternalLinkBrowsers,
    chooseExternalLinkApp: decodeExternalLinkBrowserOrNull,
    externalLinkFallback: decodeExternalLinkFallback,
    openChatWindow: decodeVoid,
    getChatWindows: decodeChatWindowTargets,
    chatWindows: decodeChatWindowTargets,
    quitShortcutHint: decodeQuitShortcutHint,
    editCommand: decodeEditCommandRequest,
  }),
  ...bridgeGroup(IPC_ENDPOINTS.providers, {
    connectProvider: decodeAgentStatusFromMain,
    connectProviderInMainlandChina: decodeAgentStatusFromMain,
    cancelProviderSignIn: decodeAgentStatusFromMain,
    refreshAgentProviders: decodeAgentStatusFromMain,
    setProviderOn: decodeAgentStatusFromMain,
    setProviderHidden: decodeAgentStatusFromMain,
    restartProvider: decodeAgentStatusFromMain,
    cancelProviderRestart: decodeAgentStatusFromMain,
    chooseInstalledCli: decodeAgentStatusFromMain,
    updateProviderCli: decodeAgentStatusFromMain,
    setProviderApiKey: decodeAgentStatusFromMain,
    clearProviderApiKey: decodeAgentStatusFromMain,
    getProviderApiKeyState: decodeProviderApiKeyState,
    startProviderCodeLogin: decodeProviderCodeLoginStart,
    cancelProviderCodeLogin: decodeAgentStatusFromMain,
    connectProviderAccount: decodeAgentStatusFromMain,
    connectProviderAccountKey: decodeAgentStatusFromMain,
    cancelProviderAccountSignIn: decodeAgentStatusFromMain,
    renameProviderAccount: decodeAgentStatusFromMain,
    removeProviderAccount: decodeAgentStatusFromMain,
    setProviderAccountPool: decodeAgentStatusFromMain,
    setLiveVoiceAccount: decodeAgentStatusFromMain,
    signOutProvider: decodeAgentStatusFromMain,
    providerUsageResets: decodeProviderUsageResetsFromMain,
    resetProviderUsage: decodeProviderUsageResetOutcomeFromMain,
  }),
  browserDock: bridgeGroup(IPC_ENDPOINTS.browserDock, {
    publishPresentation: decodeVoid,
    getPresentation: decodeBrowserDockPresentation,
    presentation: decodeBrowserDockPresentation,
    performAction: decodeVoid,
    action: decodeBrowserDockAction,
    setFrame: decodeVoid,
    shown: decodeBrowserDockShown,
  }),
  agentDock: bridgeGroup(IPC_ENDPOINTS.agentDock, {
    publishPresentation: decodeVoid,
    getPresentation: decodeAgentDockPresentation,
    presentation: decodeAgentDockPresentation,
    performAction: decodeVoid,
    action: decodeAgentDockAction,
    setInteractive: decodeVoid,
    setInputRegion: decodeVoid,
    setExtent: decodeVoid,
    setXWayland: decodeVoid,
    closeChat: decodeVoid,
    listDisplays: decodeAgentDockDisplays,
    drag: decodeVoid,
    moved: decodeAgentDockOffset,
  }),
  dynamicIsland: bridgeGroup(IPC_ENDPOINTS.dynamicIsland, {
    getPreference: decodeDynamicIslandPreference,
    setPreference: decodeDynamicIslandPreference,
    publishPresentation: decodeVoid,
    getPresentation: decodeDynamicIslandPresentation,
    preference: decodeDynamicIslandPreference,
    presentation: decodeDynamicIslandPresentation,
    geometry: decodeDynamicIslandGeometry,
    getBuiltInDisplayGeometry: decodeDynamicIslandGeometry,
    performAction: decodeVoid,
    performHaptic: decodeVoid,
    action: decodeDynamicIslandAction,
    openBrowserTakeover: decodeVoid,
    setInteractive: decodeVoid,
    setInputRegion: decodeVoid,
    setXWayland: decodeVoid,
  }),
  computerUse: bridgeGroup(IPC_ENDPOINTS.computerUse, {
    getState: decodeComputerUseState,
    openPermissionPane: decodeComputerUseState,
    closePermissionHelp: decodeVoid,
    getPermissionApp: decodeComputerUsePermissionApp,
    startPermissionAppDrag: decodeVoid,
    revealPermissionApp: decodeVoid,
    highlightPlacement: decodeComputerUseHighlightPlacement,
  }),
  macAutomation: bridgeGroup(IPC_ENDPOINTS.macAutomation, {
    request: decodeMacAutomationResults,
    requestItem: decodeMacAccessResult,
    accessState: decodeMacAccessState,
    health: decodeMacPermissionHealth,
    askHealth: decodeMacPermissionHealth,
    signingStatus: decodeLocalSigningStatus,
    setUpSigning: decodeLocalSigningSetupResult,
    signingProgress: decodeLocalSigningStep,
  }),
  marionLife: bridgeGroup(IPC_ENDPOINTS.marionLife, {
    get: decodeMarionLifeState,
    setKey: decodeMarionLifeState,
    setOptions: decodeMarionLifeState,
    test: decodeMarionLifeTestResult,
    syncNow: decodeMarionLifeState,
    addComposio: decodeVoid,
    changed: decodeMarionLifeState,
    connectivity: decodeConnectivityNotice,
  }),
  phoneAccess: bridgeGroup(IPC_ENDPOINTS.phoneAccess, {
    getStatus: decodePhoneAccessStatus,
    setEnabled: decodePhoneAccessStatus,
    linkTailscale: decodePhoneAccessStatus,
    resetPairing: decodePhoneAccessStatus,
    setMarionCode: decodePhoneAccessStatus,
    changed: decodePhoneAccessStatus,
    getAlertSettings: decodePhoneAlertSettings,
    setAlertSettings: decodePhoneAlertSettings,
    sendTestAlert: decodeUrgentAlertReport,
    pushKey: decodePhonePushKey,
    pushSubscribe: decodePhoneAccessStatus,
    pushUnsubscribe: decodePhoneAccessStatus,
  }),
  computers: {
    ...bridgeGroup(IPC_ENDPOINTS.computers, {
      list: decodeComputersOverview,
      add: decodeComputersOverview,
      remove: decodeComputersOverview,
      reconnect: decodeComputersOverview,
      planMove: decodeBotMovePlan,
      moveBot: decodeComputersOverview,
      restoreBot: decodeComputersOverview,
      keepBotHere: decodeComputersOverview,
      deleteCopy: decodeComputersOverview,
      dismissMove: decodeComputersOverview,
      dismissMessage: decodeComputersOverview,
      setMacSteps: decodeComputersOverview,
      answerMacStep: decodeComputersOverview,
      stopMacStep: decodeComputersOverview,
      call: decodeForwardedValue,
      changed: decodeComputersOverview,
      forwarded: dropInvalid(decodeComputerEvent),
    }),
    select: selectComputer,
    phoneAccess: phoneAccessOn,
  },
  missions: bridgeGroup(IPC_ENDPOINTS.missions, {
    list: decodeMissionList,
    create: decodeMission,
    update: decodeMission,
    act: decodeMission,
    answer: decodeMission,
    remove: decodeVoid,
  }),
  marionCode: bridgeGroup(IPC_ENDPOINTS.marionCode, {
    getStatus: decodeMarionCodeStatus,
    ensureStarted: decodeMarionCodeStatus,
    restart: decodeMarionCodeStatus,
    pickFolder: decodeOptionalFolderPath,
    changed: decodeMarionCodeStatus,
  }),
  webhookRelay: bridgeGroup(IPC_ENDPOINTS.webhookRelay, {
    getStatus: decodeWebhookRelayStatus,
    save: decodeWebhookRelayStatus,
    remove: decodeWebhookRelayStatus,
    test: decodeWebhookRelayStatus,
    changed: decodeWebhookRelayStatus,
  }),
  messagingGateways: bridgeGroup(IPC_ENDPOINTS.messagingGateways, {
    list: decodeGatewayViews,
    save: decodeGatewayViews,
    test: decodeGatewayTestResult,
    forget: decodeGatewayViews,
    allow: decodeGatewayViews,
    removeSender: decodeGatewayViews,
    places: decodeGatewayPlaces,
    changed: decodeGatewayViews,
  }),
  linuxComputer: bridgeGroup(IPC_ENDPOINTS.linuxComputer, {
    overview: decodeLinuxComputerOverview,
    buildImage: decodeLinuxComputerOverview,
    removeLeftover: decodeLinuxComputerOverview,
    agent: decodeLinuxComputerAgentView,
    setSettings: decodeLinuxComputerAgentView,
    wake: decodeLinuxComputerAgentView,
    hibernate: decodeLinuxComputerAgentView,
    frame: decodeLinuxComputerFrame,
    control: decodeVoid,
    changed: decodeLinuxComputerOverview,
  }),
  taskTeach: bridgeGroup(IPC_ENDPOINTS.taskTeach, {
    surfaces: decodeTaskTeachSurfaces,
    state: decodeTaskTeachState,
    start: decodeTaskTeachState,
    pause: decodeTaskTeachState,
    resume: decodeTaskTeachState,
    undo: decodeTaskTeachState,
    stop: decodeTaskTeachDraft,
    save: decodeTaskTeachSaved,
    run: decodeWorkflowRunDetail,
    repair: decodeTaskTeachRepaired,
    changed: decodeTaskTeachState,
    progress: decodeTaskTeachRunProgress,
  }),
  learning: bridgeGroup(IPC_ENDPOINTS.learning, {
    overview: decodeLearningOverview,
    undo: decodeLearningResult,
    setSettings: decodeLearningSettings,
    learnFromChat: decodeLearnFromChatResult,
    decideSkillProposal: decodeLearningResult,
    changed: decodeVoid,
  }),
  marionImport: bridgeGroup(IPC_ENDPOINTS.marionImport, {
    choose: decodeMarionImportPreview,
    apply: decodeMarionImportResult,
    discard: decodeVoid,
  }),
  billing: bridgeGroup(IPC_ENDPOINTS.billing, {
    overview: decodeBillingOverview,
    savePlan: decodeBillingOverview,
    addPayments: decodeBillingOverview,
    editPayment: decodeBillingOverview,
    removePayment: decodeBillingOverview,
    ignoreMail: decodeBillingOverview,
    saveKey: decodeBillingOverview,
    saveBalance: decodeBillingOverview,
    setAgents: decodeBillingOverview,
  }),
  marionStats: bridgeGroup(IPC_ENDPOINTS.marionStats, {
    importStats: decodeMarionStatsImportResult,
    summary: decodeMarionStatsSummary,
    agentDetail: decodeMarionStatsAgentDetail,
    wrapped: decodeMarionStatsWrapped,
    memory: decodeLocalMemorySnapshot,
    workloadSettings: decodeWorkloadSettings,
    setWorkloadSettings: decodeWorkloadSettings,
    runDespiteMemory: decodeLocalMemorySnapshot,
    memoryChanged: decodeLocalMemorySnapshot,
  }),
  screenshots: bridgeGroup(IPC_ENDPOINTS.screenshots, {
    listRecent: decodeRecentScreenshotList,
    attach: decodeAttachments,
  }),
  backgroundProcesses: bridgeGroup(IPC_ENDPOINTS.backgroundProcesses, {
    list: decodeBackgroundProcesses,
    stop: decodeVoid,
  }),
  providerRuntimes: bridgeGroup(IPC_ENDPOINTS.providerRuntimes, {
    getStatus: decodeProviderRuntimeSnapshot,
    download: decodeProviderRuntimeSnapshot,
    cancel: decodeProviderRuntimeSnapshot,
    measureDownload: decodeProviderRuntimeDownload,
    removeDownload: decodeProviderRuntimeSnapshot,
    checkForUpdates: decodeProviderRuntimeSnapshot,
    event: decodeProviderRuntimeSnapshot,
  }),
  workflows: bridgeGroup(IPC_ENDPOINTS.workflows, {
    list: decodeWorkflowSummaries,
    get: decodeWorkflowDetail,
    create: decodeWorkflowDetail,
    rename: decodeWorkflowSummary,
    setPaused: decodeWorkflowSummary,
    exportFile: decodeWorkflowFileSaveResult,
    delete: decodeVoid,
    saveGraph: decodeWorkflowSaveResult,
    versions: decodeWorkflowVersions,
    versionGraph: decodeWorkflowGraph,
    restoreVersion: decodeWorkflowDetail,
    startRun: decodeWorkflowRunDetail,
    runStep: decodeWorkflowStep,
    stopStep: decodeVoid,
    stopRun: decodeVoid,
    retryStep: decodeWorkflowStep,
    decide: decodeVoid,
    runs: decodeWorkflowRunPage,
    run: decodeWorkflowRunDetail,
    stepSettings: decodeWorkflowStepSettings,
    rotateWebhookSecret: decodeWorkflowWebhookSecret,
    githubCatalog: decodeWorkflowGitHubCatalog,
    githubOptions: decodeWorkflowGitHubOptions,
    githubHistory: decodeWorkflowGitHubHistory,
    githubRunLastEvent: decodeWorkflowRunDetail,
    keepPicture: decodeWorkflowPictureId,
    mediaProviders: decodeWorkflowMediaProviders,
    mediaCredits: decodeWorkflowMediaCredits,
    mediaCatalog: decodeWorkflowMediaCatalog,
    mediaPrice: decodeWorkflowMediaPrice,
    folders: decodeWorkflowFoldersSnapshotFromMain,
    folderAction: decodeWorkflowFoldersSnapshotFromMain,
  }),
  crm: bridgeGroup(IPC_ENDPOINTS.crm, {
    overview: decodeCrmOverview,
    customers: decodeCrmCustomerPage,
    payments: decodeCrmPaymentPage,
    activity: decodeCrmActivityPage,
    apply: decodeCrmApplyResult,
    sourceConnect: decodeCrmApplyResult,
    sourceDisconnect: decodeCrmApplyResult,
    sourceSync: decodeCrmApplyResult,
    settings: decodeCrmSettings,
    setSettings: decodeCrmSettings,
  }),
  voice: bridgeGroup(IPC_ENDPOINTS.voice, {
    getModelStatus: decodeVoiceModelStatus,
    getModelStatuses: decodeVoiceModelStatuses,
    downloadModel: decodeVoiceModelStatus,
    cancelModelDownload: decodeVoiceModelStatus,
    removeModel: decodeVoiceModelStatus,
    getSettings: decodeVoiceSettingsState,
    setSettings: decodeVoiceSettings,
    prepareModel: decodeVoiceModelStatus,
    transcribe: decodeVoiceTranscriptionResult,
    setApiKey: decodeVoiceModelStatus,
    startStream: decodeVoiceStream,
    appendStream: decodeVoid,
    finishStream: decodeVoiceTranscriptionResult,
    cancelStream: decodeVoid,
    modelStatus: decodeVoiceModelStatus,
    streamTranscript: decodeVoiceStreamTranscript,
    getSpeechSettings: decodeSpeechSettings,
    setSpeechSettings: decodeSpeechSettings,
    getSpeechModelStatus: decodeSpeechModelStatus,
    setSpeechApiKey: decodeSpeechModelStatus,
    downloadSpeechModel: decodeSpeechModelStatus,
    cancelSpeechModelDownload: decodeSpeechModelStatus,
    removeSpeechModel: decodeSpeechModelStatus,
    speak: decodeSpeechAudio,
    warmSpeech: decodeVoid,
    keepRecording: decodeAttachment,
    speechModelStatus: decodeSpeechModelStatus,
    getServer: decodeVoiceServerSettings,
    probeServer: decodeVoiceServerProbe,
    setServer: decodeVoiceServerSettings,
    serverSettings: decodeVoiceServerSettings,
    startLive: decodeVoiceLiveSession,
    stopLive: decodeVoid,
    liveEvent: decodeVoiceLiveEvent,
  }),
  profile: bridgeGroup(IPC_ENDPOINTS.profile, {
    get: decodeOwnerProfile,
    updateName: decodeOwnerProfile,
    updateAvatar: decodeOwnerProfile,
    updateChatColor: decodeOwnerProfile,
    changed: decodeOwnerProfile,
  }),
  skills: bridgeGroup(IPC_ENDPOINTS.skills, {
    localList: decodeSkillDetails,
    localGet: decodeSkillDetail,
    localCreate: decodeSkillDetail,
    localRevise: decodeSkillDetail,
    localInstall: decodeInstalledSkill,
    get: decodeSkillDetail,
    pluginCatalog: decodeNullablePluginCatalog,
    listInstalled: decodeInstalledSkillsFromMain,
    install: decodeInstalledSkill,
    uninstall: decodeVoid,
    setEnabled: decodeInstalledSkill,
  }),
  githubConnector: bridgeGroup(IPC_ENDPOINTS.githubConnector, {
    status: decodeGitHubConnectorStatus,
    connect: decodeGitHubConnectorStatus,
    cancel: decodeGitHubConnectorStatus,
    disconnect: decodeGitHubConnectorStatus,
    repositories: decodeGitHubConnectorRepositories,
    openVerification: decodeVoid,
    openInstall: decodeVoid,
    changed: decodeGitHubConnectorStatus,
    hostStatus: decodeGitHubConnectorStatus,
    hostConnect: decodeGitHubConnectorStatus,
    hostCancel: decodeGitHubConnectorStatus,
    hostDisconnect: decodeGitHubConnectorStatus,
    hostRepositories: decodeGitHubConnectorRepositories,
    hostOpenVerification: decodeVoid,
    hostOpenInstall: decodeVoid,
  }),
  linkAccount: bridgeGroup(IPC_ENDPOINTS.linkAccount, {
    status: decodeLinkAccountStatus,
    connect: decodeLinkAccountStatus,
    cancel: decodeLinkAccountStatus,
    disconnect: decodeLinkAccountStatus,
    changed: decodeLinkAccountStatus,
  }),
  passwordManagers: bridgeGroup(IPC_ENDPOINTS.passwordManagers, {
    list: decodePasswordManagerResponses,
    connect: decodePasswordManagerResponse,
    cancel: decodePasswordManagerResponse,
    disconnect: decodePasswordManagerResponse,
    openSignIn: decodeVoid,
    changed: dropInvalid(decodePasswordManagerChange),
    hostList: decodePasswordManagerResponses,
    hostConnect: decodePasswordManagerResponse,
    hostCancel: decodePasswordManagerResponse,
    hostDisconnect: decodePasswordManagerResponse,
    hostOpenSignIn: decodeVoid,
  }),
  bitwardenConnector: bridgeGroup(IPC_ENDPOINTS.bitwardenConnector, {
    status: decodeBitwardenConnectorStatus,
    connect: decodeBitwardenConnectorStatus,
    disconnect: decodeBitwardenConnectorStatus,
    changed: decodeBitwardenConnectorStatus,
    hostStatus: decodeBitwardenConnectorStatus,
    hostConnect: decodeBitwardenConnectorStatus,
    hostDisconnect: decodeBitwardenConnectorStatus,
  }),
  vault: bridgeGroup(IPC_ENDPOINTS.vault, {
    list: decodeVaultState,
    save: decodeVaultState,
    delete: decodeVaultState,
    reveal: decodeVaultSecret,
    copy: decodeVoid,
    importCsv: decodeVaultImportResult,
    reset: decodeVaultState,
    codes: decodeVaultCodes,
    changed: decodeVaultState,
    hostList: decodeVaultState,
    hostSave: decodeVaultState,
    hostDelete: decodeVaultState,
    hostReveal: decodeVaultSecret,
    hostCopy: decodeVoid,
    hostReset: decodeVaultState,
    hostCodes: decodeVaultCodes,
    hostImportCsv: decodeVaultImportResult,
  }),
  onePasswordConnector: bridgeGroup(IPC_ENDPOINTS.onePasswordConnector, {
    status: decodeOnePasswordConnectorStatus,
    checkSetup: decodeOnePasswordConnectorStatus,
    installCli: decodeOnePasswordConnectorStatus,
    openApp: decodeVoid,
    connect: decodeOnePasswordConnectorStatus,
    connectWithToken: decodeOnePasswordConnectorStatus,
    cancel: decodeOnePasswordConnectorStatus,
    disconnect: decodeOnePasswordConnectorStatus,
    changed: decodeOnePasswordConnectorStatus,
    hostStatus: decodeOnePasswordConnectorStatus,
    hostConnectWithToken: decodeOnePasswordConnectorStatus,
    hostDisconnect: decodeOnePasswordConnectorStatus,
  }),
  gmailConnector: bridgeGroup(IPC_ENDPOINTS.gmailConnector, {
    status: decodeGmailConnectorStatus,
    connect: decodeGmailConnectorStatus,
    disconnect: decodeGmailConnectorStatus,
    check: decodeGmailConnectorStatus,
    setAgents: decodeGmailConnectorStatus,
    changed: decodeGmailConnectorStatus,
  }),
  sessions: bridgeGroup(IPC_ENDPOINTS.sessions, {
    list: decodeSessionList,
  }),
  externalSessions: bridgeGroup(IPC_ENDPOINTS.externalSessions, {
    list: decodeExternalSessionList,
    read: decodeExternalSessionTranscript,
    continue: decodeExternalSessionContinueResult,
    open: decodeVoid,
    update: decodeVoid,
    thread: decodeExternalSessionThread,
    copy: decodeExternalSessionContinueResult,
    takeOver: decodeExternalSessionThread,
  }),
  routineFeed: bridgeGroup(IPC_ENDPOINTS.routineFeed, {
    get: decodeRoutineFeed,
    create: decodeRoutineFeed,
    remove: decodeRoutineFeed,
  }),
  customProviders: bridgeGroup(IPC_ENDPOINTS.customProviders, {
    list: decodeCustomProviders,
    save: decodeCustomProviderResult,
    delete: decodeCustomProviderResult,
    update: decodeCustomProviderResult,
    refreshModels: decodeCustomProviders,
  }),
  acpRegistry: bridgeGroup(IPC_ENDPOINTS.acpRegistry, {
    search: decodeRegistryEntries,
    installed: decodeRegistryInstallations,
    status: decodeRegistryOperations,
    install: decodeRegistryInstallResult,
    cancel: decodeVoid,
    remove: decodeVoid,
  }),
  customAgents: bridgeGroup(IPC_ENDPOINTS.customAgents, {
    list: decodeCustomAgents,
    save: decodeCustomAgentResult,
    delete: decodeCustomAgentResult,
    check: decodeCustomAgentCheckResult,
    usage: decodeCustomAgentUsage,
  }),
  providerDetection: bridgeGroup(IPC_ENDPOINTS.providerDetection, {
    scanModelServers: decodeDetectedModelServers,
    scanAgents: decodeDetectedAcpAgents,
    discoverModels: decodeDiscoverModelsResult,
    getSettings: decodeProviderDetectionSettings,
    setSettings: decodeProviderDetectionSettings,
  }),
  providerAdmin: bridgeGroup(IPC_ENDPOINTS.providerAdmin, {
    startCodeLogin: decodeProviderCodeLoginStart,
    submitCodeLogin: decodeAgentStatusFromMain,
    cancelCodeLogin: decodeAgentStatusFromMain,
    startAccountCodeLogin: decodeProviderAccountCodeLoginStart,
    submitAccountCodeLogin: decodeVoid,
    accountCodeLoginStatus: decodeProviderAccountCodeLoginStatus,
    cancelAccountCodeLogin: decodeVoid,
    pasteRelaySignIn: decodeVoid,
    getApiKeyState: decodeProviderApiKeyState,
    setApiKey: decodeAgentStatusFromMain,
    clearApiKey: decodeAgentStatusFromMain,
    getRuntimes: decodeProviderRuntimeSnapshot,
    downloadRuntime: decodeProviderRuntimeSnapshot,
    cancelRuntime: decodeProviderRuntimeSnapshot,
    checkRuntimeUpdates: decodeProviderRuntimeSnapshot,
    listCustomProviders: decodeCustomProviders,
    saveCustomProvider: decodeCustomProviderResult,
    updateCustomProvider: decodeCustomProviderResult,
    deleteCustomProvider: decodeCustomProviderResult,
  }),
  hostAdmin: bridgeGroup(IPC_ENDPOINTS.hostAdmin, {
    getTimezone: decodeHostTimezoneSettings,
    setTimezone: decodeHostTimezoneSettings,
    getTurnLimits: decodeHostTurnLimits,
    setTurnLimits: decodeHostTurnLimits,
    getPersonality: decodeHostPersonality,
    setPersonality: decodeHostPersonality,
    getAgentMemoryLimit: decodeHostAgentMemoryLimit,
    setAgentMemoryLimit: decodeHostAgentMemoryLimit,
    getMemoryReview: decodeHostMemoryReview,
    setMemoryReview: decodeHostMemoryReview,
    getSkillLearning: decodeHostSkillLearning,
    setSkillLearning: decodeHostSkillLearning,
    getBrowsingMemory: decodeHostBrowsingMemory,
    setBrowsingMemory: decodeHostBrowsingMemory,
    getRemoteChatContent: decodeHostRemoteChatContent,
    setRemoteChatContent: decodeHostRemoteChatContent,
    remoteChatContent: decodeRemoteChatContentChange,
    getMachineAlerts: decodeMachineAlertSettings,
    setMachineAlerts: decodeMachineAlertSettings,
    getPromptCacheTtl: decodePromptCacheTtlSetting,
    setPromptCacheTtl: decodePromptCacheTtlSetting,
    getCacheExpiryCompaction: decodeCacheExpiryCompactionSetting,
    setCacheExpiryCompaction: decodeCacheExpiryCompactionSetting,
    getClaudeUserSetup: decodeClaudeUserSetupSetting,
    setClaudeUserSetup: decodeClaudeUserSetupSetting,
    getClaudeCompactWindow: decodeClaudeCompactWindowSetting,
    setClaudeCompactWindow: decodeClaudeCompactWindowSetting,
    getGeminiReserve: decodeGeminiReserveSetting,
    setGeminiReserve: decodeGeminiReserveSetting,
    getGeminiBatchKey: decodeGeminiBatchKeyStatus,
    setGeminiBatchKey: decodeGeminiBatchKeyStatus,
    getProviderEnvironment: decodeProviderEnvironment,
    setProviderEnvironment: decodeProviderEnvironment,
    getModelVisibility: decodeProviderModelVisibility,
    setModelVisibility: decodeProviderModelVisibility,
  }),
  agentImport: bridgeGroup(IPC_ENDPOINTS.agentImport, {
    choose: decodeAgentImportPreview,
    apply: decodeAgentImportResult,
    discard: decodeVoid,
    readSkill: decodeAgentImportSkill,
    saveSkill: decodeExportResult,
    readHermes: decodeHermesImportPreview,
    chooseHermes: decodeHermesImportPreview,
    applyHermes: decodeHermesImportResult,
    discardHermes: decodeVoid,
  }),
  instanceTransfer: bridgeGroup(IPC_ENDPOINTS.instanceTransfer, {
    summary: decodeInstanceTransferSummary,
    export: decodeInstanceExportResult,
    showExport: decodeVoid,
    choose: decodeInstanceTransferPreview,
    apply: decodeInstanceTransferResult,
    discard: decodeVoid,
  }),
  agent: {
    ...agentGroup,
    ...bridgeGroup(IPC_ENDPOINTS.agentMemories, {
      getMemorySelection: decodeOptionalMemorySelection,
      setMemoryInclusion: decodeMemorySelection,
      listMemories: decodeMemories,
      createMemory: decodeMemory,
      updateMemory: decodeMemory,
      deleteMemory: decodeVoid,
      clearMemories: decodeVoid,
    }),
    ...bridgeGroup(IPC_ENDPOINTS.sharedTables, {
      listTables: decodeTables,
      deleteTable: decodeVoid,
    }),
    ...bridgeGroup(IPC_ENDPOINTS.agentRoutines, {
      listRoutines: decodeRoutines,
      createRoutine: decodeRoutine,
      updateRoutine: decodeRoutine,
      deleteRoutine: decodeVoid,
      testRoutine: decodeRoutineRun,
      listRoutineRuns: decodeRoutineRuns,
      automationRunCommand: decodeAutomationRunCommand,
      routineCalendar: decodeRoutineCalendar,
    }),
    ...bridgeGroup(IPC_ENDPOINTS.channelMemories, {
      listChannelMemories: decodeChannelMemories,
      createChannelMemory: decodeChannelMemory,
      updateChannelMemory: decodeChannelMemory,
      deleteChannelMemory: decodeVoid,
      clearChannelMemories: decodeVoid,
    }),
    ...bridgeGroup(IPC_ENDPOINTS.channelRoutines, {
      listChannelRoutines: decodeChannelRoutines,
      createChannelRoutine: decodeChannelRoutine,
      updateChannelRoutine: decodeChannelRoutine,
      deleteChannelRoutine: decodeVoid,
      testChannelRoutine: decodeChannelRoutineRun,
      listChannelRoutineRuns: decodeChannelRoutineRuns,
    }),
    ...bridgeGroup(IPC_ENDPOINTS.mcpServers, {
      listMcpServers: decodeMcpServerConfigs,
      saveMcpServer: decodeMcpServerConfigs,
      removeMcpServer: decodeMcpServerConfigs,
      setMcpServerEnabled: decodeMcpServerConfigs,
      getMcpAccess: decodeMcpAccessSnapshot,
      setMcpAccess: decodeMcpAccessSnapshot,
      testMcpServer: decodeMcpTestResult,
      signInMcpServer: decodeMcpTestResult,
      completeMcpSignInRelay: decodeVoid,
      cancelMcpSignIn: decodeVoid,
      copyMcpSignInLink: decodeVoid,
      signOutMcpServer: decodeMcpSignInStates,
      listMcpSignIns: decodeMcpSignInStates,
      mcpSignInApp: decodeMcpSignInAppState,
      saveMcpSignInApp: decodeMcpSignInAppState,
      removeMcpSignInApp: decodeMcpSignInAppState,
    }),
    ...bridgeGroup(IPC_ENDPOINTS.agentAdmin, {
      getAgentAdminSettings: decodeAgentAdminSettings,
      getAgentHostSettings: decodeAgentHostSettingsFromMain,
      updateAgentHostSettings: decodeAgentHostSettingsFromMain,
      getAgentBackupModels: decodeAgentBackupModelSettings,
      updateAgentBackupModels: decodeAgentBackupModelSettings,
      getAgentNewChat: decodeAgentNewChatSettings,
      updateAgentNewChat: decodeAgentNewChatSettings,
      getAgentPlanCard: decodeAgentPlanCardSettings,
      updateAgentPlanCard: decodeAgentPlanCardSettings,
      getAgentBuiltinMemory: decodeAgentBuiltinMemorySettings,
      updateAgentBuiltinMemory: decodeAgentBuiltinMemorySettings,
      getAgentFastMode: decodeAgentFastModeSettings,
      updateAgentFastMode: decodeAgentFastModeSettings,
      listBrowserProfiles: decodeBrowserProfileList,
      createBrowserProfile: decodeBrowserProfileSummary,
      updateBrowserProfile: decodeBrowserProfileSummary,
      clearBrowserData: decodeVoid,
      deleteBrowserProfile: decodeVoid,
      getAgentBrowserProfile: decodeAgentBrowserProfile,
      updateAgentBrowserProfile: decodeAgentBrowserProfile,
      getAgentDefaultsOverview: decodeAgentDefaultsOverview,
      updateAgentDefaultsOverview: decodeAgentDefaultsOverview,
      setAgentDefaultChoice: decodeAgentDefaultsOverview,
      listBrowserProxies: decodeOptionalBrowserProxyList,
      saveBrowserProxy: decodeBrowserProxySummary,
      deleteBrowserProxy: decodeVoid,
      setBrowserProfileProxy: decodeVoid,
      getBrowserComputerSharing: decodeOptionalBrowserComputerSharing,
      setBrowserComputerSharing: decodeVoid,
      listBrowserTabProfiles: decodeBrowserTabProfiles,
      updateAgentAdminSettings: decodeAgentAdminSettings,
      listAgentSkills: decodeInstalledSkillsFromMain,
      installAgentSkill: decodeInstalledSkill,
      uninstallAgentSkill: decodeVoid,
      setAgentSkillEnabled: decodeInstalledSkill,
      readGithubSkills: decodeGithubSkillSourceFromMain,
    }),
    ...bridgeGroup(IPC_ENDPOINTS.agentAttachments, {
      importAttachmentData: decodeAttachments,
      chooseAttachments: decodeAttachments,
      discardDraftAttachment: decodeVoid,
      downloadAttachments: decodeVoid,
      openAttachment: decodeVoid,
      openSharedFile: decodeVoid,
      openWorkspaceFile: decodeVoid,
      previewSharedFile: decodeFilePreview,
      previewWorkspaceFile: decodeFilePreview,
      releaseFilePreview: decodeVoid,
      addPreviewPage: decodeOptionalFilePreviewPageUrl,
      listWorkspaceDirectory: decodeWorkspaceDirectory,
    }),
    ...agentFoldersGroup,
    ...bridgeGroup(IPC_ENDPOINTS.channelFolders, {
      listChannelFolders: decodeChannelFolderListFromMain,
      chooseChannelFolder: decodeChannelFolderChangeFromMain,
      addChannelFolder: decodeChannelFolderChangeFromMain,
      removeChannelFolder: decodeChannelFolderChangeFromMain,
      browseChannelFolders: decodeAgentFolderBrowse,
    }),
    ...bridgeGroup(IPC_ENDPOINTS.agentInstructions, {
      readAgentInstructions: decodeAgentInstructionsFileFromMain,
      saveAgentInstructions: decodeAgentInstructionsFileFromMain,
      revealAgentInstructions: decodeVoid,
    }),
    addDroppedAgentFolder: async (agentId, folder) => {
      const path = webUtils.getPathForFile(folder);
      if (!path)
        return {
          outcome: "refused",
          path: folder.name,
          refusal: "missing",
          list: await agentFoldersGroup.listAgentFolders(agentId),
        };
      return agentFoldersGroup.addAgentFolder({ agentId, path });
    },
    onAttachmentImport: (listener) => {
      attachmentImportListeners.add(listener);
      return () => attachmentImportListeners.delete(listener);
    },
    retryAttachmentImport: (requestId) => {
      const entry = attachmentImportFiles.get(requestId);
      if (entry) void runAttachmentImport(requestId, entry.serverId, entry.files, true);
    },
    discardAttachmentImport: (requestId) => {
      attachmentImportFiles.delete(requestId);
    },
    onEvent: (listener) =>
      agentGroup.onScopedEvent((scoped) => {
        if (scoped.serverId === selectedServerId) listener(scoped.event);
      }),
  },
  browser: {
    ...bridgeGroup(IPC_ENDPOINTS.browser, {
      open: decodeBrowserTab,
      activate: decodeVoid,
      navigate: decodeVoid,
      reload: decodeVoid,
      stop: decodeVoid,
      answerPermission: decodeVoid,
      close: decodeVoid,
      takeControl: decodeVoid,
      releaseControl: decodeVoid,
      startTeach: decodeVoid,
      stopTeach: decodeBrowserTeachSteps,
      listTabs: decodeBrowserTabs,
      getDisplayState: decodeBrowserDisplayState,
      getControlState: decodeBrowserControlState,
      capturePreview: decodeBrowserPreviewFromMain,
      setVisible: decodeVoid,
      displayState: decodeBrowserDisplayState,
      openPictureInPicture: decodeBrowserBounds,
      closePictureInPicture: decodeVoid,
      dockPictureInPicture: decodeVoid,
      hidePictureInPicture: decodeVoid,
      pictureInPictureEvent: decodeBrowserPictureInPictureEvent,
      openWindow: decodeBrowserBounds,
      closeWindow: decodeVoid,
      focusWindow: decodeVoid,
      dockWindow: decodeVoid,
      publishWindowModel: decodeVoid,
      getWindowModel: decodeBrowserWindowModel,
      sendWindowAction: decodeVoid,
      windowModel: decodeBrowserWindowModelUpdate,
      windowEvent: decodeBrowserWindowEvent,
      answerHttpSignIn: decodeVoid,
    }),
  },
  update: bridgeGroup(IPC_ENDPOINTS.update, {
    getStatus: decodeUpdateStatus,
    check: decodeUpdateStatus,
    download: decodeUpdateStatus,
    install: decodeUpdateStatus,
    getPreference: decodeUpdatePreference,
    setPreference: decodeUpdatePreference,
    cancelScheduledRestart: decodeUpdateStatus,
    restartWhenIdle: decodeUpdateStatus,
    cancelIdleRestart: decodeUpdateStatus,
    restartNow: decodeUpdateStatus,
    event: decodeUpdateStatus,
    preference: decodeUpdatePreference,
  }),
  notifications: bridgeGroup(IPC_ENDPOINTS.notifications, {
    getPreference: decodeNotificationPreference,
    setPreference: decodeNotificationPreference,
    test: decodeVoid,
    openSettings: decodeVoid,
    opened: decodeNotificationOpenedEvent,
    workflowOpened: decodeWorkflowNotificationOpenedEvent,
  }),
  maintenance: bridgeGroup(IPC_ENDPOINTS.maintenance, {
    exportData: decodeExportResult,
    exportDiagnostics: decodeExportResult,
  }),
  plugins: bridgeGroup(IPC_ENDPOINTS.plugins, {
    takePendingListing: decodePendingListing,
    openListing: dropInvalid(decodePendingListing),
  }),
  events: bridgeGroup(IPC_ENDPOINTS.events, {
    getStatus: decodeEventStatus,
    listRoutines: decodeEventRoutines,
    saveRoutine: decodeSaveEventRoutineResult,
    deleteRoutine: decodeVoid,
    testRoutine: decodeVoid,
    rotateSecret: decodeWebhookSecret,
    setSecret: decodeVoid,
    giveSecretToAgent: decodeAgentWebhookSecret,
    sendTestEvent: decodeWebhookTestResult,
    listActivity: decodeEventActivity,
  }),
  storage: bridgeGroup(IPC_ENDPOINTS.storage, {
    getUsage: decodeOptionalStorageUsage,
    getDisk: decodeOptionalStorageDisk,
    getMachineMetrics: decodeOptionalMachineMetrics,
    deleteFile: decodeVoid,
    clear: decodeVoid,
    openFile: decodeVoid,
    openLocation: decodeVoid,
    getLibraryFolders: decodeOptionalLibraryFoldersSnapshot,
    changeLibraryFolders: decodeLibraryFoldersSnapshot,
    getRemovableRuntimes: decodeRemovableRuntimes,
    removeRemovableRuntimes: decodeRemovableRuntimes,
  }),
};

contextBridge.exposeInMainWorld("marion", marionApi);
