import type { AgentProviderRef, DownloadableProviderId, ManagedProviderId } from "./agent-providers";
import type { AppAppearancePreference, SetAppAppearancePreferenceInput } from "./app-appearance";
import type { AppInterfaceSizePreference, SetAppInterfaceSizePreferenceInput } from "./app-interface-size";
import type { AppLanguagePreference, SetAppLanguagePreferenceInput } from "./app-language";
import type { AppLogoColorPreference, SetAppLogoColorPreferenceInput } from "./app-logo-color";
import type {
  AcpRegistryEntry,
  AcpRegistryInstallation,
  AcpRegistryInstallInput,
  AcpRegistryOperation,
} from "./ipc-acp-registry";
import type {
  AgentAdminSettings,
  AgentBackupModelSettings,
  AgentBuiltinMemorySettings,
  AgentDefaultsOverview,
  AgentFastModeSettings,
  AgentHostSettings,
  AgentNewChatSettings,
  AgentPlanCardSettings,
  SetAgentDefaultChoiceInput,
  UpdateAgentAdminSettingsInput,
  UpdateAgentBackupModelsInput,
  UpdateAgentBuiltinMemoryInput,
  UpdateAgentDefaultsInput,
  UpdateAgentFastModeInput,
  UpdateAgentHostSettingsInput,
  UpdateAgentNewChatInput,
  UpdateAgentPlanCardInput,
} from "./ipc-agent-admin";
import type { AgentAnalytics, AgentAnalyticsInput } from "./ipc-agent-analytics";
import type {
  AgentDockAction,
  AgentDockDisplayInfo,
  AgentDockDragPhase,
  AgentDockExtent,
  AgentDockInputRect,
  AgentDockOffset,
  AgentDockPresentation,
  SetAgentDockInteractiveInput,
  SetAgentDockXWaylandInput,
} from "./ipc-agent-dock";
import type { AgentIpcRequest, ScopedAgentEvent } from "./ipc-agent-events";
import type {
  AddAgentFolderInput,
  AgentExclusionChange,
  AgentFolderBrowse,
  AgentFolderChange,
  AgentFolderInput,
  AgentFolderList,
  BrowseAgentFoldersInput,
  ChooseAgentFolderInput,
} from "./ipc-agent-folders";
import type { AvatarColor, ClientAgentModelOption } from "./ipc-agent-identity";
import type {
  AgentImportPreview,
  AgentImportResult,
  AgentImportSkillSource,
  ApplyAgentImportInput,
} from "./ipc-agent-import";
import type { AgentInstructionsFile, SaveAgentInstructionsInput } from "./ipc-agent-instructions";
import type {
  AgentMemory,
  AgentMemoryLimitPreference,
  AgentMemorySelectionState,
  CreateAgentMemoryInput,
  DeleteAgentMemoryInput,
  HostAgentMemoryLimit,
  HostBrowsingMemory,
  HostMemoryReview,
  SetAgentMemoryInclusionInput,
  UpdateAgentMemoryInput,
} from "./ipc-agent-memories";
import type {
  AgentNotificationLevelsSnapshot,
  SetAgentNotificationLevelInput,
  SetOwnServerNotificationLevelInput,
} from "./ipc-agent-notification-levels";
import type {
  AgentProfileDraft,
  GenerateAgentProfileInput,
  SaveAgentProfileInput,
  SaveAgentProfileResult,
} from "./ipc-agent-profile";
import type { AgentRuntimePrompt, AgentRuntimeSnapshot } from "./ipc-agent-runtime";
import type {
  AgentSessionSettings,
  ResetAgentSessionSettingInput,
  SetAgentSessionSettingInput,
} from "./ipc-agent-session-settings";
import type { AskSideQuestionInput } from "./ipc-agent-side-question";
import type {
  AccountUsage,
  AccountUsageRequest,
  AgentProviderId,
  AgentStatus,
  ConnectProviderAccountInput,
  ConnectProviderAccountKeyInput,
  PasteProviderRelaySignInInput,
  ProviderAccountCodeLoginStart,
  ProviderAccountCodeLoginStatus,
  ProviderApiKeyState,
  ProviderCodeLoginStart,
  ProviderUsageResetOutcome,
  ProviderUsageResets,
  RemoveProviderAccountInput,
  RenameProviderAccountInput,
  ResetProviderUsageInput,
  SetLiveVoiceAccountInput,
  SetProviderAccountPoolInput,
  SetProviderApiKeyInput,
  SubmitProviderAccountCodeLoginInput,
  SubmitProviderCodeLoginInput,
} from "./ipc-agent-status";
import type {
  AgentTask,
  AgentTaskInput,
  AgentTaskPage,
  AgentTaskReadState,
  AgentTasksSnapshot,
  AgentTaskWindow,
  ArchivedAgentTasksPage,
  BranchAgentTaskInput,
  ListArchivedAgentTasksInput,
  MarkAgentTaskReadInput,
  ReadAgentTaskAroundInput,
  ReadAgentTaskPageInput,
  RenameAgentTaskInput,
  RunQueuedMessageAsTaskInput,
  StartAgentTaskInput,
} from "./ipc-agent-tasks";
import type { AgentWaitsSnapshot, CancelAgentWaitInput } from "./ipc-agent-waits";
import type {
  AgentDefaults,
  AvatarImageInput,
  ClientAgentSummary,
  CreateAgentInput,
  DuplicateAgentResult,
  SetAgentAvatarInput,
  UpdateAgentInput,
} from "./ipc-agents";
import type {
  AppInfo,
  AppSetupState,
  BackgroundProcess,
  ChatWindowTarget,
  ComputerUseHighlightPlacement,
  ComputerUsePermissionApp,
  ComputerUseState,
  EditCommandRequest,
  ExportResult,
  ExternalDestination,
  IdleRestartTarget,
  LocalSigningSetupResult,
  LocalSigningStatus,
  LocalSigningStep,
  MacAccessItem,
  MacAccessResult,
  MacAccessState,
  MacAutomationResult,
  MacAutomationTarget,
  MacHealthTarget,
  MacPermissionHealth,
  MacPermissionId,
  OwnerProfile,
  ProviderRuntimeSnapshot,
  RendererTimingReport,
  SaveSetupInput,
  SentMessageStats,
  UpdatePreference,
  UpdatePreferenceChange,
  UpdateStatus,
} from "./ipc-app-auth";
import type { AppBehaviorPreference, AppBehaviorPreferenceChange } from "./ipc-app-behavior";
import type {
  AgentApproval,
  ApprovalAutomationPreference,
  FullAccessPreference,
  ReadPendingApprovalInput,
  RespondToApprovalInput,
  RespondToBrowserTakeoverInput,
} from "./ipc-approvals";
import type {
  AttachmentDataInput,
  AttachmentImportProgress,
  ChooseAttachmentsInput,
  DownloadAttachmentsInput,
  DraftAttachment,
  FilePreview,
  ImportAttachmentsInput,
  OpenAttachmentInput,
  OpenSharedFileInput,
  OpenWorkspaceFileInput,
  PreviewSharedFileInput,
  PreviewWorkspaceFileInput,
  WorkspaceDirectory,
} from "./ipc-attachments";
import type {
  BillingAddPaymentsInput,
  BillingAgentsInput,
  BillingBalanceInput,
  BillingEditPaymentInput,
  BillingKeyInput,
  BillingMailReference,
  BillingOverview,
  BillingOverviewInput,
  BillingPaymentReference,
  BillingPlanInput,
} from "./ipc-billing";
import type { BitwardenConnectorStatus, BitwardenHostConnectInput } from "./ipc-bitwarden-connector";
import type {
  BrowserBounds,
  BrowserControlState,
  BrowserDisplayState,
  BrowserHttpSignInInput,
  BrowserNavigateInput,
  BrowserOpenInput,
  BrowserPermissionAnswer,
  BrowserPictureInPictureEvent,
  BrowserPreview,
  BrowserTab,
  BrowserTeachStep,
  BrowserTeachStopInput,
  BrowserVisibilityInput,
  BrowserWindowAction,
  BrowserWindowEvent,
  BrowserWindowModel,
} from "./ipc-browser";
import type { BrowserDockAction, BrowserDockFrame, BrowserDockPresentation } from "./ipc-browser-dock";
import type {
  AgentBrowserProfile,
  BrowserProfileList,
  BrowserProfileSummary,
  BrowserTabProfile,
  ClearBrowserDataInput,
  UpdateAgentBrowserProfileInput,
  UpdateBrowserProfileInput,
} from "./ipc-browser-profiles";
import type {
  BrowserComputerSharing,
  BrowserProxyList,
  BrowserProxySummary,
  DeleteBrowserProxyInput,
  SaveBrowserProxyInput,
  SetBrowserProfileProxyInput,
} from "./ipc-browser-proxies";
import type { LocalBrowserSecretResponse } from "./ipc-browser-secret";
import type { CacheExpiryCompactionSetting } from "./ipc-cache-expiry-compaction";
import type {
  BrowseChannelFoldersInput,
  ChannelFolderChange,
  ChannelFolderInput,
  ChannelFolderList,
} from "./ipc-channel-folders";
import type {
  ChannelMemory,
  CreateChannelMemoryInput,
  DeleteChannelMemoryInput,
  UpdateChannelMemoryInput,
} from "./ipc-channel-memories";
import type {
  ChannelRoutine,
  ChannelRoutineRun,
  CreateChannelRoutineInput,
  DeleteChannelRoutineInput,
  ListChannelRoutineRunsInput,
  TestChannelRoutineInput,
  UpdateChannelRoutineInput,
} from "./ipc-channel-routines";
import type {
  Channel,
  ChannelCommand,
  ChannelPage,
  ChannelReadInput,
  ChannelSummary,
  DeleteChannelMessageInput,
  SetChannelImageInput,
} from "./ipc-chat-channels";
import type { ClaudeCompactWindowSetting } from "./ipc-claude-compact-window";
import type { ClaudeUserSetupSetting } from "./ipc-claude-user-setup";
import type {
  AddComputerInput,
  BotMoveInput,
  BotMovePlan,
  ComputerCallInput,
  ComputerEvent,
  ComputersOverview,
} from "./ipc-computers";
import type {
  CancelMessageLinkInput,
  ConversationFileSearchPage,
  ConversationPage,
  ConversationReadState,
  ConversationSearchPage,
  ConversationSnapshot,
  ConversationWithReadState,
  DeleteConversationMessageInput,
  MarkConversationReadInput,
  MarkConversationUnreadInput,
  OpenMessageLinkInput,
  PasteMessageLinkInput,
  ReadConversationPageInput,
  RespondToPromptInput,
  SearchConversationFilesInput,
  SearchConversationMessagesInput,
  SendMessageInput,
  SetMessageReactionInput,
  WithdrawFeedbackInput,
  WithdrawFeedbackResult,
} from "./ipc-conversations";
import type {
  CrmActivityPage,
  CrmActivityPageInput,
  CrmApplyResult,
  CrmChange,
  CrmCustomerPage,
  CrmCustomerPageInput,
  CrmOverview,
  CrmPaymentPage,
  CrmPaymentPageInput,
  CrmSettings,
  CrmSourceConnectInput,
  CrmSourceInput,
} from "./ipc-crm";
import type {
  CheckCustomAgentInput,
  CustomAgentCheckResult,
  CustomAgentResult,
  CustomAgentSummary,
  CustomAgentUsage,
  DeleteCustomAgentInput,
  DetectedAcpAgent,
  SaveCustomAgentInput,
} from "./ipc-custom-agents";
import type {
  CustomProviderResult,
  CustomProviderSummary,
  DeleteCustomProviderInput,
  SaveCustomProviderInput,
  UpdateCustomProviderInput,
} from "./ipc-custom-providers";
import type {
  BrowserTakeoverPage,
  DynamicIslandAction,
  DynamicIslandGeometry,
  DynamicIslandPreference,
  DynamicIslandPresentation,
  SetDynamicIslandInteractiveInput,
  SetDynamicIslandPreferenceInput,
} from "./ipc-dynamic-island";
import type {
  AgentWebhookSecret,
  EventActivity,
  EventRoutine,
  EventRoutineRef,
  EventStatus,
  ListEventActivityInput,
  ListEventRoutinesInput,
  SaveEventRoutineInput,
  SaveEventRoutineResult,
  SetWebhookSecretInput,
  WebhookSecret,
  WebhookTestResult,
} from "./ipc-events";
import type {
  ExternalLinkBrowser,
  ExternalLinkBrowsers,
  ExternalLinkFallback,
  ExternalLinkPreference,
} from "./ipc-external-links";
import type {
  ExternalSessionContinueInput,
  ExternalSessionContinueResult,
  ExternalSessionList,
  ExternalSessionListInput,
  ExternalSessionReadInput,
  ExternalSessionThread,
  ExternalSessionThreadInput,
  ExternalSessionTranscript,
  ExternalSessionUpdateInput,
} from "./ipc-external-sessions";
import type { GitHubConnectorRepositories, GitHubConnectorStatus } from "./ipc-github-connector";
import type { GithubSkillSource } from "./ipc-github-skills";
import type { GmailAccountReference, GmailAgentsInput, GmailConnectInput, GmailConnectorStatus } from "./ipc-gmail";
import type { ApplyHermesImportInput, HermesImportPreview } from "./ipc-hermes-import";
import type { HiddenAgentsSnapshot, SetAgentHiddenInput } from "./ipc-hidden-agents";
import type { HostAnalytics, HostAnalyticsInput } from "./ipc-host-analytics";
import type { HostPersonality } from "./ipc-host-personality";
import type { HostTimezoneSettings } from "./ipc-host-timezone";
import type { HostTurnLimits, HostTurnLimitsInput } from "./ipc-host-turn-limits";
import type {
  ApplyInstanceTransferInput,
  ExportInstanceInput,
  InstanceExportResult,
  InstanceTransferPreview,
  InstanceTransferResult,
  InstanceTransferSummary,
} from "./ipc-instance-transfer";
import type {
  DecideSkillProposalInput,
  LearnFromChatInput,
  LearnFromChatResult,
  LearningOverview,
  LearningResult,
  LearningSettings,
  UndoLearningInput,
} from "./ipc-learning";
import type { LibraryFolderAction, LibraryFoldersSnapshot } from "./ipc-library-folders";
import type { LinkAccountStatus } from "./ipc-link-account";
import type {
  LinuxComputerAgentInput,
  LinuxComputerAgentView,
  LinuxComputerControlInput,
  LinuxComputerFrame,
  LinuxComputerOverview,
  RemoveLinuxComputerLeftoverInput,
  SetLinuxComputerSettingsInput,
} from "./ipc-linux-computer";
import type { LocalMemorySnapshot, WorkloadSettings } from "./ipc-local-memory";
import type { AnswerMacStepInput, MacStepRef, SetMacStepsInput } from "./ipc-mac-steps";
import type { MachineAlertSettings, MachineMetrics } from "./ipc-machine-resources";
import type { MarionCodePickFolderInput, MarionCodeStatus } from "./ipc-marion-code";
import type { ApplyMarionImportInput, MarionImportPreview, MarionImportResult } from "./ipc-marion-import";
import type {
  AddComposioServerInput,
  ConnectivityNotice,
  MarionLifeState,
  MarionLifeTestResult,
  SetMarionLifeKeyInput,
  SetMarionLifeOptionsInput,
} from "./ipc-marion-life";
import type {
  MarionStatsAgentDetail,
  MarionStatsAgentInput,
  MarionStatsImportResult,
  MarionStatsInput,
  MarionStatsSummary,
  MarionStatsWrapped,
  MarionStatsWrappedInput,
} from "./ipc-marion-stats";
import type { McpAccessSnapshot, SetMcpAccessInput } from "./ipc-mcp-access";
import type {
  CancelMcpSignInInput,
  CompleteMcpSignInRelayInput,
  McpServerConfig,
  McpSignInAppInput,
  McpSignInAppState,
  McpSignInRelayPage,
  McpSignInState,
  McpTestResult,
  RemoveMcpServerInput,
  SaveMcpServerInput,
  SaveMcpSignInAppInput,
  SetMcpServerEnabledInput,
  SignOutMcpServerInput,
  TestMcpServerInput,
} from "./ipc-mcp-servers";
import type { MediaApprovalRead, ReadMediaApprovalInput, RespondToMediaApprovalInput } from "./ipc-media-approval";
import type { PinnedMessagesSnapshot, SetMessagePinnedInput } from "./ipc-message-pins";
import type {
  GatewayPlace,
  GatewayPlatform,
  GatewaySenderInput,
  GatewayTestResult,
  GatewayView,
  RemoveGatewaySenderInput,
  SaveGatewayInput,
} from "./ipc-messaging-gateways";
import type {
  AnswerMissionInput,
  CreateMissionInput,
  Mission,
  MissionActionInput,
  UpdateMissionInput,
} from "./ipc-missions";
import type { ProviderModelVisibility, ProviderModelVisibilityChange } from "./ipc-model-visibility";
import type {
  NotificationOpenedEvent,
  NotificationPreference,
  WorkflowNotificationOpenedEvent,
} from "./ipc-notifications";
import type {
  OnePasswordConnectInput,
  OnePasswordConnectorStatus,
  OnePasswordHostConnectInput,
} from "./ipc-onepassword-connector";
import type { PasswordManagerConnectInput, PasswordManagerId, PasswordManagerStatus } from "./ipc-password-managers";
import type {
  PhoneAccessStatus,
  PhoneAlertSettings,
  PhonePushKey,
  PhonePushSubscriptionInput,
  PhonePushUnsubscribeInput,
  SendTestAlertInput,
  SetPhoneAccessInput,
  SetPhoneAlertSettingsInput,
  SetPhoneMarionCodeInput,
  UrgentAlertReport,
} from "./ipc-phone-access";
import type { PromptCacheTtl, PromptCacheTtlSetting } from "./ipc-prompt-cache";
import type {
  DetectedModelServer,
  DiscoverModelsInput,
  DiscoverModelsResult,
  ProviderDetectionSettings,
} from "./ipc-provider-detection";
import type {
  ProviderEnvironment,
  ProviderEnvironmentProvider,
  ProviderEnvironmentUpdate,
} from "./ipc-provider-environment";
import type {
  AcknowledgeFailedTurnInput,
  BusyMessageModePreference,
  CancelQueuedMessageInput,
  EditQueuedMessageInput,
  InterruptTurnInput,
  QueuedMessageReceipt,
  QueueSnapshot,
  ReorderQueueInput,
  SetQueuePausedInput,
  SteerQueuedMessageInput,
  StopBuilderRunsInput,
  UpdateQueuedMessageInput,
} from "./ipc-queue";
import type { GeminiBatchKeyStatus, GeminiReserveSetting } from "./ipc-quota-floor";
import type { HostRemoteChatContent, RemoteChatContentChange } from "./ipc-remote-chat-content";
import type {
  CreateRoutineInput,
  DeleteRoutineInput,
  ListRoutineRunsInput,
  Routine,
  RoutineCalendar,
  RoutineCalendarInput,
  RoutineFeed,
  RoutineRun,
  TestRoutineInput,
  UpdateRoutineInput,
} from "./ipc-routines";
import type { AttachScreenshotInput, ListRecentScreenshotsInput, RecentScreenshotList } from "./ipc-screenshots";
import type { SessionList } from "./ipc-sessions";
import type { DeleteSharedTableInput, SharedTable } from "./ipc-shared-tables";
import type { SidebarLayoutAction, SidebarLayoutSnapshot } from "./ipc-sidebar-layout";
import type { SetSidebarPinsInput, SidebarPinsSnapshot } from "./ipc-sidebar-pins";
import type {
  CreateLocalSkillInput,
  HostSkillLearning,
  InstalledSkill,
  InstallLocalSkillInput,
  InstallSkillInput,
  LocalSkillRevisionInput,
  MarketplaceSkillDetail,
  ReviseLocalSkillInput,
  SetEnabledSkillInput,
  UninstallSkillInput,
} from "./ipc-skills";
import type {
  ClearStorageInput,
  DeleteStoredFileInput,
  GetStorageUsageInput,
  OpenStorageLocationInput,
  OpenStoredFileInput,
  ProviderRuntimeDownload,
  RemovableRuntimes,
  StorageDisk,
  StorageUsage,
} from "./ipc-storage";
import type {
  TaskTeachDraft,
  TaskTeachRepaired,
  TaskTeachRepairInput,
  TaskTeachRunInput,
  TaskTeachRunProgress,
  TaskTeachSaved,
  TaskTeachSaveInput,
  TaskTeachStartInput,
  TaskTeachState,
  TaskTeachStopInput,
  TaskTeachSurfaceInfo,
} from "./ipc-task-teach";
import type { VaultImportResult, VaultSaveInput, VaultSecretRequest, VaultState, VaultTwoStepCodes } from "./ipc-vault";
import type {
  SpeechApiKeyInput,
  SpeechAudio,
  SpeechInput,
  SpeechModelStatus,
  SpeechSettings,
  VoiceApiKeyInput,
  VoiceLiveEvent,
  VoiceLiveSession,
  VoiceLiveStart,
  VoiceLiveStop,
  VoiceModelRequest,
  VoiceModelStatus,
  VoiceServerConnection,
  VoiceServerProbe,
  VoiceServerSave,
  VoiceServerSettings,
  VoiceSettings,
  VoiceSettingsState,
  VoiceStream,
  VoiceStreamAudio,
  VoiceStreamTranscript,
  VoiceTranscriptionInput,
  VoiceTranscriptionResult,
} from "./ipc-voice";
import type { SaveWebhookRelayInput, WebhookRelayStatus } from "./ipc-webhook-relay";
import type { WorkflowFileSaveResult } from "./ipc-workflow-file";
import type { WorkflowFolderAction, WorkflowFoldersSnapshot } from "./ipc-workflow-folders";
import type {
  WorkflowGitHubCatalog,
  WorkflowGitHubHistory,
  WorkflowGitHubLastEventInput,
  WorkflowGitHubRepositoryInput,
  WorkflowGitHubRepositoryOptions,
} from "./ipc-workflow-github";
import type {
  CreateWorkflowInput,
  DecideWorkflowStepInput,
  RenameWorkflowInput,
  RetryWorkflowStepInput,
  RunWorkflowStepInput,
  SaveWorkflowGraphInput,
  SetWorkflowPausedInput,
  StartWorkflowRunInput,
  WorkflowDetail,
  WorkflowGraph,
  WorkflowMediaCatalog,
  WorkflowMediaCredits,
  WorkflowMediaPrice,
  WorkflowMediaPriceRequest,
  WorkflowMediaProviders,
  WorkflowRunDetail,
  WorkflowRunPage,
  WorkflowRunsInput,
  WorkflowSaveResult,
  WorkflowStep,
  WorkflowStepSettings,
  WorkflowSummary,
  WorkflowTriggerInput,
  WorkflowVersion,
  WorkflowVersionInput,
  WorkflowWebhookSecret,
} from "./ipc-workflows";
import type { ModelDefaults, ModelDefaultsChange } from "./model-defaults";
import type { PhoneValue } from "./phone-wire";
import type { PluginCatalog } from "./plugin-catalog";
import type { AgentActiveQueues } from "./team-protocol/agent-active-queues-v1";
import type { ChannelCompactAvailability } from "./team-protocol/channel-compact-availability-v1";
import type {
  UniversalMemoriesSnapshot,
  UniversalMemoryChange,
  UniversalSkillChange,
  UniversalSkillsSnapshot,
} from "./universal-team";

declare const payloadType: unique symbol;
declare const resultType: unique symbol;
declare const untypedBrand: unique symbol;
declare const serverArgument: unique symbol;

export interface Untyped {
  readonly [untypedBrand]: true;
}

export type ServerScope = "payload" | "empty";

export type ServerArgument = "optional" | "required";

export interface RequestEndpoint<Channel extends string = string, Payload = unknown, Result = unknown> {
  readonly kind: "request";
  readonly channel: Channel;
  readonly scope?: ServerScope;
  readonly [payloadType]?: Payload;
  readonly [resultType]?: Result;
}

export interface ScopedRequestEndpoint<
  Channel extends string = string,
  Inner = unknown,
  Result = unknown,
  Server extends ServerArgument = ServerArgument,
> extends RequestEndpoint<Channel, AgentIpcRequest<Inner>, Result> {
  readonly scope: ServerScope;
  readonly [serverArgument]?: Server;
}

export interface EventEndpoint<Channel extends string = string, Payload = unknown> {
  readonly kind: "event";
  readonly channel: Channel;
  readonly [payloadType]?: Payload;
}

export type IpcEndpoint = RequestEndpoint | EventEndpoint;
export type IpcEndpointGroup = Readonly<Record<string, IpcEndpoint>>;

function request<Payload, Result>(): <Channel extends string>(
  channel: Channel & ([Payload] extends [AgentIpcRequest<unknown>] ? never : unknown),
) => RequestEndpoint<Channel, Payload, Result> {
  return (channel) => ({ kind: "request", channel });
}

function scopedRequest<Inner, Result, Server extends ServerArgument = "optional">(): <Channel extends string>(
  channel: Channel,
) => ScopedRequestEndpoint<Channel, Inner, Result, Server> {
  return (channel) => ({ kind: "request", channel, scope: "payload" });
}

function scopedQuery<Result, Server extends ServerArgument = "optional">(): <Channel extends string>(
  channel: Channel,
) => ScopedRequestEndpoint<Channel, null, Result, Server> {
  return (channel) => ({ kind: "request", channel, scope: "empty" });
}

function event<Payload>(): <Channel extends string>(channel: Channel) => EventEndpoint<Channel, Payload> {
  return (channel) => ({ kind: "event", channel });
}

export const IPC_ENDPOINTS = {
  app: {
    getAppInfo: request<undefined, AppInfo>()("app:get-info"),
    getSetupState: request<undefined, AppSetupState>()("app:get-setup-state"),
    saveSetup: request<SaveSetupInput, AppSetupState>()("app:save-setup"),
    reportRendererTiming: request<RendererTimingReport, void>()("app:report-renderer-timing"),
    getApprovalAutomation: request<undefined, ApprovalAutomationPreference>()("app:get-approval-automation"),
    approvalAutomation: event<ApprovalAutomationPreference>()("app:approval-automation"),
    getFullAccessPreference: request<undefined, FullAccessPreference>()("app:get-full-access"),
    setFullAccessPreference: request<FullAccessPreference, FullAccessPreference>()("app:set-full-access"),
    fullAccessPreference: event<FullAccessPreference>()("app:full-access"),
    getBusyMessageModePreference: request<undefined, BusyMessageModePreference>()("app:get-busy-message-mode"),
    getAgentDefaults: request<undefined, AgentDefaults>()("app:get-agent-defaults"),
    getModelDefaults: request<undefined, ModelDefaults>()("app:get-model-defaults"),
    setModelDefaults: request<ModelDefaultsChange, ModelDefaults>()("app:set-model-defaults"),
    modelDefaults: event<ModelDefaults>()("app:model-defaults"),
    getUniversalMemories: request<undefined, UniversalMemoriesSnapshot>()("app:get-universal-memories"),
    changeUniversalMemories: request<UniversalMemoryChange, UniversalMemoriesSnapshot>()(
      "app:change-universal-memories",
    ),
    universalMemories: event<UniversalMemoriesSnapshot>()("app:universal-memories"),
    getUniversalSkills: request<undefined, UniversalSkillsSnapshot>()("app:get-universal-skills"),
    setUniversalSkill: request<UniversalSkillChange, UniversalSkillsSnapshot>()("app:set-universal-skill"),
    universalSkills: event<UniversalSkillsSnapshot>()("app:universal-skills"),
    getAgentMemoryLimitPreference: request<undefined, AgentMemoryLimitPreference>()("app:get-agent-memory-limit"),
    agentMemoryLimitPreference: event<AgentMemoryLimitPreference>()("app:agent-memory-limit"),
    getAppBehaviorPreference: request<undefined, AppBehaviorPreference>()("app:get-behavior-preference"),
    setAppBehaviorPreference: request<AppBehaviorPreferenceChange, AppBehaviorPreference>()(
      "app:set-behavior-preference",
    ),
    openLoginItemsSettings: request<undefined, void>()("app:open-login-items-settings"),
    getAppLanguagePreference: request<undefined, AppLanguagePreference>()("app:get-language-preference"),
    setAppLanguagePreference: request<SetAppLanguagePreferenceInput, AppLanguagePreference>()(
      "app:set-language-preference",
    ),
    appLanguagePreference: event<AppLanguagePreference>()("app:language-preference"),
    getAppLogoColorPreference: request<undefined, AppLogoColorPreference>()("app:get-logo-color-preference"),
    setAppLogoColorPreference: request<SetAppLogoColorPreferenceInput, AppLogoColorPreference>()(
      "app:set-logo-color-preference",
    ),
    appLogoColorPreference: event<AppLogoColorPreference>()("app:logo-color-preference"),
    getAppAppearancePreference: request<undefined, AppAppearancePreference>()("app:get-appearance-preference"),
    setAppAppearancePreference: request<SetAppAppearancePreferenceInput, AppAppearancePreference>()(
      "app:set-appearance-preference",
    ),
    appAppearancePreference: event<AppAppearancePreference>()("app:appearance-preference"),
    listInstalledFonts: request<undefined, string[]>()("app:list-installed-fonts"),
    getAppInterfaceSizePreference: request<undefined, AppInterfaceSizePreference>()(
      "app:get-interface-size-preference",
    ),
    setAppInterfaceSizePreference: request<SetAppInterfaceSizePreferenceInput, AppInterfaceSizePreference>()(
      "app:set-interface-size-preference",
    ),
    appInterfaceSizePreference: event<AppInterfaceSizePreference>()("app:interface-size-preference"),
    openSettings: event<undefined>()("app:open-settings"),
    openUpdateSettings: event<undefined>()("app:open-update-settings"),
    openExternal: request<ExternalDestination, void>()("app:open-external"),
    getSentMessageStats: request<undefined, SentMessageStats>()("app:get-sent-message-stats"),
    getReaderMemberId: request<undefined, string | null>()("app:get-reader-member-id"),
    openUrl: request<string, void>()("app:open-url"),
    getExternalLinkPreference: request<undefined, ExternalLinkPreference>()("app:get-external-link-preference"),
    setExternalLinkPreference: request<ExternalLinkPreference, ExternalLinkPreference>()(
      "app:set-external-link-preference",
    ),
    listExternalLinkBrowsers: request<undefined, ExternalLinkBrowsers>()("app:list-external-link-browsers"),
    chooseExternalLinkApp: request<undefined, ExternalLinkBrowser | null>()("app:choose-external-link-app"),
    externalLinkFallback: event<ExternalLinkFallback>()("app:external-link-fallback"),
    openChatWindow: request<ChatWindowTarget, void>()("app:open-chat-window"),
    getChatWindows: request<undefined, ChatWindowTarget[]>()("app:get-chat-windows"),
    chatWindows: event<ChatWindowTarget[]>()("app:chat-windows"),
    quitShortcutHint: event<ClientAgentSummary[] | null>()("app:quit-shortcut-hint"),
    editCommand: event<EditCommandRequest>()("app:edit-command"),
  },
  maintenance: {
    exportData: request<undefined, ExportResult>()("maintenance:export-data"),
    exportDiagnostics: request<undefined, ExportResult>()("maintenance:export-diagnostics"),
  },
  providers: {
    setProviderOn: request<{ provider: AgentProviderId; on: boolean }, AgentStatus>()("app:set-provider-on"),
    setProviderHidden: request<
      { provider: AgentProviderId; hidden: boolean; firstChoiceOnly?: boolean },
      AgentStatus
    >()("app:set-provider-hidden"),
    connectProvider: request<AgentProviderId, AgentStatus>()("app:connect-provider"),
    connectProviderInMainlandChina: request<AgentProviderId, AgentStatus>()("app:connect-provider-mainland-china"),
    cancelProviderSignIn: request<AgentProviderId, AgentStatus>()("app:cancel-provider-sign-in"),
    refreshAgentProviders: request<{ automatic: boolean } | undefined, AgentStatus>()("app:refresh-agent-providers"),
    restartProvider: request<AgentProviderId, AgentStatus>()("app:restart-provider"),
    cancelProviderRestart: request<AgentProviderId, AgentStatus>()("app:cancel-provider-restart"),
    chooseInstalledCli: request<{ provider: ManagedProviderId; installed: boolean }, AgentStatus>()(
      "app:choose-installed-cli",
    ),
    updateProviderCli: request<ManagedProviderId, AgentStatus>()("app:update-provider-cli"),
    setProviderApiKey: request<SetProviderApiKeyInput, AgentStatus>()("app:set-provider-api-key"),
    clearProviderApiKey: request<AgentProviderId, AgentStatus>()("app:clear-provider-api-key"),
    getProviderApiKeyState: request<AgentProviderId, ProviderApiKeyState>()("app:get-provider-api-key-state"),
    startProviderCodeLogin: request<AgentProviderId, ProviderCodeLoginStart>()("app:start-provider-code-login"),
    cancelProviderCodeLogin: request<AgentProviderId, AgentStatus>()("app:cancel-provider-code-login"),
    connectProviderAccount: request<ConnectProviderAccountInput, AgentStatus>()("app:connect-provider-account"),
    connectProviderAccountKey: request<ConnectProviderAccountKeyInput, AgentStatus>()(
      "app:connect-provider-account-key",
    ),
    cancelProviderAccountSignIn: request<RemoveProviderAccountInput, AgentStatus>()(
      "app:cancel-provider-account-sign-in",
    ),
    renameProviderAccount: request<RenameProviderAccountInput, AgentStatus>()("app:rename-provider-account"),
    removeProviderAccount: request<RemoveProviderAccountInput, AgentStatus>()("app:remove-provider-account"),
    setProviderAccountPool: request<SetProviderAccountPoolInput, AgentStatus>()("app:set-provider-account-pool"),
    setLiveVoiceAccount: request<SetLiveVoiceAccountInput, AgentStatus>()("app:set-live-voice-account"),
    signOutProvider: request<AgentProviderId, AgentStatus>()("app:sign-out-provider"),
    providerUsageResets: request<AgentProviderId, ProviderUsageResets[]>()("app:provider-usage-resets"),
    resetProviderUsage: request<ResetProviderUsageInput, ProviderUsageResetOutcome>()("app:reset-provider-usage"),
  },
  providerRuntimes: {
    getStatus: request<undefined, ProviderRuntimeSnapshot>()("provider-runtimes:get-status"),
    download: request<DownloadableProviderId, ProviderRuntimeSnapshot>()("provider-runtimes:download"),
    cancel: request<DownloadableProviderId, ProviderRuntimeSnapshot>()("provider-runtimes:cancel"),
    measureDownload: request<ManagedProviderId, ProviderRuntimeDownload>()("provider-runtimes:measure-download"),
    removeDownload: request<ManagedProviderId, ProviderRuntimeSnapshot>()("provider-runtimes:remove-download"),
    checkForUpdates: request<undefined, ProviderRuntimeSnapshot>()("provider-runtimes:check-for-updates"),
    event: event<ProviderRuntimeSnapshot>()("provider-runtimes:event"),
  },
  voice: {
    getModelStatus: request<undefined, VoiceModelStatus>()("voice:get-model-status"),
    getModelStatuses: request<undefined, VoiceModelStatus[]>()("voice:get-model-statuses"),
    prepareModel: request<undefined, VoiceModelStatus>()("voice:prepare-model"),
    downloadModel: request<VoiceModelRequest, VoiceModelStatus>()("voice:download-model"),
    cancelModelDownload: request<VoiceModelRequest, VoiceModelStatus>()("voice:cancel-model-download"),
    removeModel: request<VoiceModelRequest, VoiceModelStatus>()("voice:remove-model"),
    getSettings: request<undefined, VoiceSettingsState>()("voice:get-settings"),
    setSettings: request<VoiceSettings, VoiceSettings>()("voice:set-settings"),
    transcribe: request<VoiceTranscriptionInput, VoiceTranscriptionResult>()("voice:transcribe"),
    setApiKey: request<VoiceApiKeyInput, VoiceModelStatus>()("voice:set-api-key"),
    startStream: request<undefined, VoiceStream>()("voice:start-stream"),
    appendStream: request<VoiceStreamAudio, void>()("voice:append-stream"),
    finishStream: request<VoiceStream, VoiceTranscriptionResult>()("voice:finish-stream"),
    cancelStream: request<VoiceStream, void>()("voice:cancel-stream"),
    modelStatus: event<VoiceModelStatus>()("voice:model-status"),
    streamTranscript: event<VoiceStreamTranscript>()("voice:stream-transcript"),
    getSpeechSettings: request<undefined, SpeechSettings>()("voice:get-speech-settings"),
    setSpeechSettings: request<SpeechSettings, SpeechSettings>()("voice:set-speech-settings"),
    getSpeechModelStatus: request<undefined, SpeechModelStatus>()("voice:get-speech-model-status"),
    setSpeechApiKey: request<SpeechApiKeyInput, SpeechModelStatus>()("voice:set-speech-api-key"),
    downloadSpeechModel: request<undefined, SpeechModelStatus>()("voice:download-speech-model"),
    cancelSpeechModelDownload: request<undefined, SpeechModelStatus>()("voice:cancel-speech-model-download"),
    removeSpeechModel: request<undefined, SpeechModelStatus>()("voice:remove-speech-model"),
    speak: request<SpeechInput, SpeechAudio>()("voice:speak"),
    warmSpeech: request<undefined, void>()("voice:warm-speech"),
    keepRecording: request<VoiceTranscriptionInput, DraftAttachment>()("voice:keep-recording"),
    speechModelStatus: event<SpeechModelStatus>()("voice:speech-model-status"),
    getServer: request<undefined, VoiceServerSettings | null>()("voice:get-server"),
    probeServer: request<VoiceServerConnection, VoiceServerProbe>()("voice:probe-server"),
    setServer: request<VoiceServerSave, VoiceServerSettings | null>()("voice:set-server"),
    serverSettings: event<VoiceServerSettings | null>()("voice:server-settings"),
    startLive: scopedRequest<VoiceLiveStart, VoiceLiveSession>()("voice:start-live"),
    stopLive: request<VoiceLiveStop, void>()("voice:stop-live"),
    liveEvent: event<VoiceLiveEvent>()("voice:live-event"),
  },
  dynamicIsland: {
    getPreference: request<undefined, DynamicIslandPreference>()("dynamic-island:get-preference"),
    setPreference: request<SetDynamicIslandPreferenceInput, DynamicIslandPreference>()("dynamic-island:set-preference"),
    publishPresentation: request<DynamicIslandPresentation, void>()("dynamic-island:publish-presentation"),
    getPresentation: request<undefined, DynamicIslandPresentation>()("dynamic-island:get-presentation"),
    presentation: event<DynamicIslandPresentation>()("dynamic-island:presentation"),
    preference: event<DynamicIslandPreference>()("dynamic-island:preference"),
    geometry: event<DynamicIslandGeometry>()("dynamic-island:geometry"),
    getBuiltInDisplayGeometry: request<undefined, DynamicIslandGeometry>()(
      "dynamic-island:get-built-in-display-geometry",
    ),
    performAction: request<DynamicIslandAction, void>()("dynamic-island:perform-action"),
    performHaptic: request<undefined, void>()("dynamic-island:perform-haptic"),
    action: event<DynamicIslandAction>()("dynamic-island:action"),
    openBrowserTakeover: request<BrowserTakeoverPage, void>()("dynamic-island:open-browser-takeover"),
    setInteractive: request<SetDynamicIslandInteractiveInput, void>()("dynamic-island:set-interactive"),
    setInputRegion: request<AgentDockInputRect[], void>()("dynamic-island:set-input-region"),
    setXWayland: request<SetAgentDockXWaylandInput, void>()("dynamic-island:set-xwayland"),
  },
  browserDock: {
    publishPresentation: request<BrowserDockPresentation | null, void>()("browser-dock:publish-presentation"),
    getPresentation: request<undefined, BrowserDockPresentation | null>()("browser-dock:get-presentation"),
    presentation: event<BrowserDockPresentation | null>()("browser-dock:presentation"),
    performAction: request<BrowserDockAction, void>()("browser-dock:perform-action"),
    action: event<BrowserDockAction>()("browser-dock:action"),
    setFrame: request<BrowserDockFrame, void>()("browser-dock:set-frame"),
    shown: event<boolean>()("browser-dock:shown"),
  },
  agentDock: {
    publishPresentation: request<AgentDockPresentation | null, void>()("agent-dock:publish-presentation"),
    getPresentation: request<undefined, AgentDockPresentation | null>()("agent-dock:get-presentation"),
    presentation: event<AgentDockPresentation | null>()("agent-dock:presentation"),
    performAction: request<AgentDockAction, void>()("agent-dock:perform-action"),
    action: event<AgentDockAction>()("agent-dock:action"),
    setInteractive: request<SetAgentDockInteractiveInput, void>()("agent-dock:set-interactive"),
    setInputRegion: request<AgentDockInputRect[], void>()("agent-dock:set-input-region"),
    setExtent: request<AgentDockExtent | null, void>()("agent-dock:set-extent"),
    setXWayland: request<SetAgentDockXWaylandInput, void>()("agent-dock:set-xwayland"),
    closeChat: event<undefined>()("agent-dock:close-chat"),
    listDisplays: request<undefined, AgentDockDisplayInfo[]>()("agent-dock:list-displays"),
    drag: request<AgentDockDragPhase, void>()("agent-dock:drag"),
    moved: event<AgentDockOffset>()("agent-dock:moved"),
  },
  computerUse: {
    getState: request<undefined, ComputerUseState>()("computer-use:get-state"),
    openPermissionPane: request<MacPermissionId, ComputerUseState>()("computer-use:open-permission-pane"),
    closePermissionHelp: request<undefined, void>()("computer-use:close-permission-help"),
    getPermissionApp: request<undefined, ComputerUsePermissionApp | null>()("computer-use:get-permission-app"),
    startPermissionAppDrag: request<undefined, void>()("computer-use:start-permission-app-drag"),
    revealPermissionApp: request<undefined, void>()("computer-use:reveal-permission-app"),
    highlightPlacement: event<ComputerUseHighlightPlacement>()("computer-use:highlight-placement"),
  },
  marionLife: {
    get: request<undefined, MarionLifeState>()("marion-life:get"),
    setKey: request<SetMarionLifeKeyInput, MarionLifeState>()("marion-life:set-key"),
    setOptions: request<SetMarionLifeOptionsInput, MarionLifeState>()("marion-life:set-options"),
    test: request<undefined, MarionLifeTestResult>()("marion-life:test"),
    syncNow: request<undefined, MarionLifeState>()("marion-life:sync-now"),
    addComposio: request<AddComposioServerInput, void>()("marion-life:add-composio"),
    changed: event<MarionLifeState>()("marion-life:changed"),
    connectivity: event<ConnectivityNotice>()("marion-life:connectivity"),
  },
  phoneAccess: {
    getStatus: request<undefined, PhoneAccessStatus>()("phone-access:get-status"),
    setEnabled: request<SetPhoneAccessInput, PhoneAccessStatus>()("phone-access:set-enabled"),
    linkTailscale: request<undefined, PhoneAccessStatus>()("phone-access:link-tailscale"),
    resetPairing: request<undefined, PhoneAccessStatus>()("phone-access:reset-pairing"),
    setMarionCode: request<SetPhoneMarionCodeInput, PhoneAccessStatus>()("phone-access:set-marion-code"),
    changed: event<PhoneAccessStatus>()("phone-access:changed"),
    getAlertSettings: request<undefined, PhoneAlertSettings>()("phone-access:get-alert-settings"),
    setAlertSettings: request<SetPhoneAlertSettingsInput, PhoneAlertSettings>()("phone-access:set-alert-settings"),
    sendTestAlert: request<SendTestAlertInput, UrgentAlertReport>()("phone-access:send-test-alert"),
    pushKey: request<undefined, PhonePushKey>()("phone-access:push-key"),
    pushSubscribe: request<PhonePushSubscriptionInput, PhoneAccessStatus>()("phone-access:push-subscribe"),
    pushUnsubscribe: request<PhonePushUnsubscribeInput, PhoneAccessStatus>()("phone-access:push-unsubscribe"),
  },
  computers: {
    list: request<undefined, ComputersOverview>()("computers:list"),
    add: request<AddComputerInput, ComputersOverview>()("computers:add"),
    remove: request<string, ComputersOverview>()("computers:remove"),
    reconnect: request<string, ComputersOverview>()("computers:reconnect"),
    planMove: request<BotMoveInput, BotMovePlan>()("computers:plan-move"),
    moveBot: request<BotMoveInput, ComputersOverview>()("computers:move-bot"),
    restoreBot: request<string, ComputersOverview>()("computers:restore-bot"),
    keepBotHere: request<string, ComputersOverview>()("computers:keep-bot-here"),
    deleteCopy: request<string, ComputersOverview>()("computers:delete-copy"),
    dismissMessage: request<string, ComputersOverview>()("computers:dismiss-message"),
    dismissMove: request<string, ComputersOverview>()("computers:dismiss-move"),
    setMacSteps: request<SetMacStepsInput, ComputersOverview>()("computers:set-mac-steps"),
    answerMacStep: request<AnswerMacStepInput, ComputersOverview>()("computers:answer-mac-step"),
    stopMacStep: request<MacStepRef, ComputersOverview>()("computers:stop-mac-step"),
    call: request<ComputerCallInput, PhoneValue>()("computers:call"),
    changed: event<ComputersOverview>()("computers:changed"),
    forwarded: event<ComputerEvent>()("computers:event"),
  },
  missions: {
    list: request<string, Mission[]>()("missions:list"),
    create: request<CreateMissionInput, Mission>()("missions:create"),
    update: request<UpdateMissionInput, Mission>()("missions:update"),
    act: request<MissionActionInput, Mission>()("missions:act"),
    answer: request<AnswerMissionInput, Mission>()("missions:answer"),
    remove: request<string, void>()("missions:remove"),
  },
  marionCode: {
    getStatus: request<undefined, MarionCodeStatus>()("marion-code:get-status"),
    ensureStarted: request<undefined, MarionCodeStatus>()("marion-code:ensure-started"),
    restart: request<undefined, MarionCodeStatus>()("marion-code:restart"),
    pickFolder: request<MarionCodePickFolderInput | undefined, string | null>()("marion-code:pick-folder"),
    changed: event<MarionCodeStatus>()("marion-code:changed"),
  },
  webhookRelay: {
    getStatus: request<undefined, WebhookRelayStatus>()("webhook-relay:get-status"),
    save: request<SaveWebhookRelayInput, WebhookRelayStatus>()("webhook-relay:save"),
    remove: request<undefined, WebhookRelayStatus>()("webhook-relay:remove"),
    test: request<undefined, WebhookRelayStatus>()("webhook-relay:test"),
    changed: event<WebhookRelayStatus>()("webhook-relay:changed"),
  },
  messagingGateways: {
    list: request<undefined, GatewayView[]>()("messaging-gateways:list"),
    save: request<SaveGatewayInput, GatewayView[]>()("messaging-gateways:save"),
    test: request<GatewayPlatform, GatewayTestResult>()("messaging-gateways:test"),
    forget: request<GatewayPlatform, GatewayView[]>()("messaging-gateways:forget"),
    allow: request<GatewaySenderInput, GatewayView[]>()("messaging-gateways:allow"),
    removeSender: request<RemoveGatewaySenderInput, GatewayView[]>()("messaging-gateways:remove-sender"),
    places: request<undefined, GatewayPlace[]>()("messaging-gateways:places"),
    changed: event<GatewayView[]>()("messaging-gateways:changed"),
  },
  linuxComputer: {
    overview: request<undefined, LinuxComputerOverview>()("linux-computer:overview"),
    buildImage: request<undefined, LinuxComputerOverview>()("linux-computer:build-image"),
    removeLeftover: request<RemoveLinuxComputerLeftoverInput, LinuxComputerOverview>()(
      "linux-computer:remove-leftover",
    ),
    agent: request<LinuxComputerAgentInput, LinuxComputerAgentView>()("linux-computer:agent"),
    setSettings: request<SetLinuxComputerSettingsInput, LinuxComputerAgentView>()("linux-computer:set-settings"),
    wake: request<LinuxComputerAgentInput, LinuxComputerAgentView>()("linux-computer:wake"),
    hibernate: request<LinuxComputerAgentInput, LinuxComputerAgentView>()("linux-computer:hibernate"),
    frame: request<LinuxComputerAgentInput, LinuxComputerFrame | null>()("linux-computer:frame"),
    control: request<LinuxComputerControlInput, void>()("linux-computer:control"),
    changed: event<LinuxComputerOverview>()("linux-computer:changed"),
  },
  taskTeach: {
    surfaces: request<undefined, TaskTeachSurfaceInfo[]>()("task-teach:surfaces"),
    state: request<undefined, TaskTeachState>()("task-teach:state"),
    start: request<TaskTeachStartInput, TaskTeachState>()("task-teach:start"),
    pause: request<undefined, TaskTeachState>()("task-teach:pause"),
    resume: request<undefined, TaskTeachState>()("task-teach:resume"),
    undo: request<undefined, TaskTeachState>()("task-teach:undo"),
    stop: request<TaskTeachStopInput, TaskTeachDraft | null>()("task-teach:stop"),
    save: request<TaskTeachSaveInput, TaskTeachSaved>()("task-teach:save"),
    run: request<TaskTeachRunInput, WorkflowRunDetail>()("task-teach:run"),
    repair: request<TaskTeachRepairInput, TaskTeachRepaired>()("task-teach:repair"),
    changed: event<TaskTeachState>()("task-teach:changed"),
    progress: event<TaskTeachRunProgress>()("task-teach:progress"),
  },
  learning: {
    overview: request<undefined, LearningOverview | null>()("learning:overview"),
    undo: request<UndoLearningInput, LearningResult>()("learning:undo"),
    setSettings: request<LearningSettings, LearningSettings>()("learning:set-settings"),
    learnFromChat: request<LearnFromChatInput, LearnFromChatResult>()("learning:learn-from-chat"),
    decideSkillProposal: request<DecideSkillProposalInput, LearningResult>()("learning:decide-skill-proposal"),
    changed: event<undefined>()("learning:changed"),
  },
  marionImport: {
    choose: request<undefined, MarionImportPreview | null>()("marion-import:choose"),
    apply: request<ApplyMarionImportInput, MarionImportResult>()("marion-import:apply"),
    discard: request<string, void>()("marion-import:discard"),
  },
  billing: {
    overview: request<BillingOverviewInput, BillingOverview>()("billing:overview"),
    savePlan: request<BillingPlanInput, BillingOverview>()("billing:save-plan"),
    addPayments: request<BillingAddPaymentsInput, BillingOverview>()("billing:add-payments"),
    editPayment: request<BillingEditPaymentInput, BillingOverview>()("billing:edit-payment"),
    removePayment: request<BillingPaymentReference, BillingOverview>()("billing:remove-payment"),
    ignoreMail: request<BillingMailReference, BillingOverview>()("billing:ignore-mail"),
    saveKey: request<BillingKeyInput, BillingOverview>()("billing:save-key"),
    saveBalance: request<BillingBalanceInput, BillingOverview>()("billing:save-balance"),
    setAgents: request<BillingAgentsInput, BillingOverview>()("billing:set-agents"),
  },
  marionStats: {
    importStats: request<undefined, MarionStatsImportResult | null>()("marion-stats:import"),
    summary: request<MarionStatsInput, MarionStatsSummary>()("marion-stats:summary"),
    agentDetail: request<MarionStatsAgentInput, MarionStatsAgentDetail>()("marion-stats:agent-detail"),
    wrapped: request<MarionStatsWrappedInput, MarionStatsWrapped>()("marion-stats:wrapped"),
    memory: request<undefined, LocalMemorySnapshot>()("marion-stats:memory"),
    workloadSettings: request<undefined, WorkloadSettings>()("marion-stats:workload-settings"),
    setWorkloadSettings: request<WorkloadSettings, WorkloadSettings>()("marion-stats:set-workload-settings"),
    runDespiteMemory: request<undefined, LocalMemorySnapshot>()("marion-stats:run-despite-memory"),
    memoryChanged: event<LocalMemorySnapshot>()("marion-stats:memory-changed"),
  },
  screenshots: {
    listRecent: request<ListRecentScreenshotsInput, RecentScreenshotList>()("screenshots:list-recent"),
    attach: scopedRequest<AttachScreenshotInput, DraftAttachment[]>()("screenshots:attach"),
  },
  macAutomation: {
    request: request<readonly MacAutomationTarget[], MacAutomationResult[]>()("mac-automation:request"),
    requestItem: request<MacAccessItem, MacAccessResult>()("mac-automation:request-item"),
    accessState: request<MacAccessItem, MacAccessState>()("mac-automation:access-state"),
    health: request<undefined, MacPermissionHealth>()("mac-automation:health"),
    askHealth: request<MacHealthTarget, MacPermissionHealth>()("mac-automation:ask-health"),
    signingStatus: request<undefined, LocalSigningStatus>()("mac-automation:signing-status"),
    setUpSigning: request<undefined, LocalSigningSetupResult>()("mac-automation:set-up-signing"),
    signingProgress: event<LocalSigningStep>()("mac-automation:signing-progress"),
  },
  backgroundProcesses: {
    list: scopedQuery<BackgroundProcess[] | null, "required">()("background-processes:list"),
    stop: scopedRequest<string, void, "required">()("background-processes:stop"),
  },
  skills: {
    localList: request<undefined, MarketplaceSkillDetail[]>()("skills:local-list"),
    localGet: request<LocalSkillRevisionInput, MarketplaceSkillDetail>()("skills:local-get"),
    localCreate: request<CreateLocalSkillInput, MarketplaceSkillDetail>()("skills:local-create"),
    localRevise: request<ReviseLocalSkillInput, MarketplaceSkillDetail>()("skills:local-revise"),
    localInstall: request<InstallLocalSkillInput, InstalledSkill>()("skills:local-install"),
    get: request<string, MarketplaceSkillDetail>()("skills:get"),
    pluginCatalog: request<undefined, PluginCatalog | null>()("skills:plugin-catalog"),
    listInstalled: request<string, InstalledSkill[]>()("skills:list-installed"),
    install: request<InstallSkillInput, InstalledSkill>()("skills:install"),
    uninstall: request<UninstallSkillInput, void>()("skills:uninstall"),
    setEnabled: request<SetEnabledSkillInput, InstalledSkill>()("skills:set-enabled"),
  },
  customProviders: {
    list: request<undefined, CustomProviderSummary[]>()("custom-providers:list"),
    save: request<SaveCustomProviderInput, CustomProviderResult>()("custom-providers:save"),
    delete: request<DeleteCustomProviderInput, CustomProviderResult>()("custom-providers:delete"),
    update: request<UpdateCustomProviderInput, CustomProviderResult>()("custom-providers:update"),
    refreshModels: request<undefined, CustomProviderSummary[]>()("custom-providers:refresh-models"),
  },
  providerDetection: {
    scanModelServers: scopedQuery<DetectedModelServer[], "required">()("provider-detection:scan-model-servers"),
    discoverModels: scopedRequest<DiscoverModelsInput, DiscoverModelsResult, "required">()(
      "provider-detection:discover-models",
    ),
    getSettings: scopedQuery<ProviderDetectionSettings, "required">()("provider-detection:get-settings"),
    setSettings: scopedRequest<ProviderDetectionSettings, ProviderDetectionSettings, "required">()(
      "provider-detection:set-settings",
    ),
    scanAgents: scopedQuery<DetectedAcpAgent[], "required">()("provider-detection:scan-agents"),
  },
  acpRegistry: {
    search: scopedRequest<string, AcpRegistryEntry[]>()("acp-registry:search"),
    installed: scopedQuery<AcpRegistryInstallation[]>()("acp-registry:installed"),
    status: scopedQuery<AcpRegistryOperation[]>()("acp-registry:status"),
    install: scopedRequest<AcpRegistryInstallInput, CustomAgentResult>()("acp-registry:install"),
    cancel: scopedRequest<string, void>()("acp-registry:cancel"),
    remove: scopedRequest<string, void>()("acp-registry:remove"),
  },
  customAgents: {
    list: scopedQuery<CustomAgentSummary[], "required">()("custom-agents:list"),
    save: scopedRequest<SaveCustomAgentInput, CustomAgentResult, "required">()("custom-agents:save"),
    delete: scopedRequest<DeleteCustomAgentInput, CustomAgentResult, "required">()("custom-agents:delete"),
    check: request<CheckCustomAgentInput, CustomAgentCheckResult>()("custom-agents:check"),
    usage: request<undefined, CustomAgentUsage[]>()("custom-agents:usage"),
  },
  providerAdmin: {
    startCodeLogin: scopedRequest<AgentProviderId, ProviderCodeLoginStart, "required">()(
      "provider-admin:start-code-login",
    ),
    submitCodeLogin: scopedRequest<SubmitProviderCodeLoginInput, AgentStatus, "required">()(
      "provider-admin:submit-code-login",
    ),
    cancelCodeLogin: scopedRequest<AgentProviderId, AgentStatus, "required">()("provider-admin:cancel-code-login"),
    startAccountCodeLogin: scopedRequest<ConnectProviderAccountInput, ProviderAccountCodeLoginStart, "required">()(
      "provider-admin:start-account-code-login",
    ),
    submitAccountCodeLogin: scopedRequest<SubmitProviderAccountCodeLoginInput, void, "required">()(
      "provider-admin:submit-account-code-login",
    ),
    accountCodeLoginStatus: scopedRequest<RemoveProviderAccountInput, ProviderAccountCodeLoginStatus, "required">()(
      "provider-admin:account-code-login-status",
    ),
    cancelAccountCodeLogin: scopedRequest<RemoveProviderAccountInput, void, "required">()(
      "provider-admin:cancel-account-code-login",
    ),
    pasteRelaySignIn: scopedRequest<PasteProviderRelaySignInInput, void, "required">()(
      "provider-admin:paste-relay-sign-in",
    ),
    getApiKeyState: scopedRequest<AgentProviderId, ProviderApiKeyState, "required">()(
      "provider-admin:get-api-key-state",
    ),
    setApiKey: scopedRequest<SetProviderApiKeyInput, AgentStatus, "required">()("provider-admin:set-api-key"),
    clearApiKey: scopedRequest<AgentProviderId, AgentStatus, "required">()("provider-admin:clear-api-key"),
    getRuntimes: scopedQuery<ProviderRuntimeSnapshot, "required">()("provider-admin:get-runtimes"),
    downloadRuntime: scopedRequest<DownloadableProviderId, ProviderRuntimeSnapshot, "required">()(
      "provider-admin:download-runtime",
    ),
    cancelRuntime: scopedRequest<DownloadableProviderId, ProviderRuntimeSnapshot, "required">()(
      "provider-admin:cancel-runtime",
    ),
    checkRuntimeUpdates: scopedQuery<ProviderRuntimeSnapshot, "required">()("provider-admin:check-runtime-updates"),
    listCustomProviders: scopedQuery<CustomProviderSummary[], "required">()("provider-admin:list-custom-providers"),
    saveCustomProvider: scopedRequest<SaveCustomProviderInput, CustomProviderResult, "required">()(
      "provider-admin:save-custom-provider",
    ),
    updateCustomProvider: scopedRequest<UpdateCustomProviderInput, CustomProviderResult, "required">()(
      "provider-admin:update-custom-provider",
    ),
    deleteCustomProvider: scopedRequest<DeleteCustomProviderInput, CustomProviderResult, "required">()(
      "provider-admin:delete-custom-provider",
    ),
  },
  hostAdmin: {
    getTimezone: scopedQuery<HostTimezoneSettings, "required">()("host-admin:get-timezone"),
    setTimezone: scopedRequest<string | null, HostTimezoneSettings, "required">()("host-admin:set-timezone"),
    getTurnLimits: scopedQuery<HostTurnLimits, "required">()("host-admin:get-turn-limits"),
    setTurnLimits: scopedRequest<HostTurnLimitsInput, HostTurnLimits, "required">()("host-admin:set-turn-limits"),
    getPersonality: scopedQuery<HostPersonality, "required">()("host-admin:get-personality"),
    setPersonality: scopedRequest<HostPersonality, HostPersonality, "required">()("host-admin:set-personality"),
    getAgentMemoryLimit: scopedQuery<HostAgentMemoryLimit, "required">()("host-admin:get-agent-memory-limit"),
    setAgentMemoryLimit: scopedRequest<number, HostAgentMemoryLimit, "required">()("host-admin:set-agent-memory-limit"),
    getMemoryReview: scopedQuery<HostMemoryReview, "required">()("host-admin:get-memory-review"),
    setMemoryReview: scopedRequest<number, HostMemoryReview, "required">()("host-admin:set-memory-review"),
    getSkillLearning: scopedQuery<HostSkillLearning, "required">()("host-admin:get-skill-learning"),
    setSkillLearning: scopedRequest<string, HostSkillLearning, "required">()("host-admin:set-skill-learning"),
    getBrowsingMemory: scopedQuery<HostBrowsingMemory, "required">()("host-admin:get-browsing-memory"),
    setBrowsingMemory: scopedRequest<boolean, HostBrowsingMemory, "required">()("host-admin:set-browsing-memory"),
    getRemoteChatContent: scopedQuery<HostRemoteChatContent, "required">()("host-admin:get-remote-chat-content"),
    setRemoteChatContent: scopedRequest<boolean, HostRemoteChatContent, "required">()(
      "host-admin:set-remote-chat-content",
    ),
    remoteChatContent: event<RemoteChatContentChange>()("host-admin:remote-chat-content"),
    getMachineAlerts: scopedQuery<MachineAlertSettings, "required">()("host-admin:get-machine-alerts"),
    setMachineAlerts: scopedRequest<MachineAlertSettings, MachineAlertSettings, "required">()(
      "host-admin:set-machine-alerts",
    ),
    getPromptCacheTtl: scopedQuery<PromptCacheTtlSetting, "required">()("host-admin:get-prompt-cache-ttl"),
    setPromptCacheTtl: scopedRequest<PromptCacheTtl, PromptCacheTtlSetting, "required">()(
      "host-admin:set-prompt-cache-ttl",
    ),
    getCacheExpiryCompaction: scopedQuery<CacheExpiryCompactionSetting, "required">()(
      "host-admin:get-cache-expiry-compaction",
    ),
    setCacheExpiryCompaction: scopedRequest<boolean, CacheExpiryCompactionSetting, "required">()(
      "host-admin:set-cache-expiry-compaction",
    ),
    getClaudeUserSetup: scopedQuery<ClaudeUserSetupSetting, "required">()("host-admin:get-claude-user-setup"),
    setClaudeUserSetup: scopedRequest<boolean, ClaudeUserSetupSetting, "required">()(
      "host-admin:set-claude-user-setup",
    ),
    getClaudeCompactWindow: scopedQuery<ClaudeCompactWindowSetting, "required">()(
      "host-admin:get-claude-compact-window",
    ),
    setClaudeCompactWindow: scopedRequest<number | null, ClaudeCompactWindowSetting, "required">()(
      "host-admin:set-claude-compact-window",
    ),
    getGeminiReserve: scopedQuery<GeminiReserveSetting, "required">()("host-admin:get-gemini-reserve"),
    setGeminiReserve: scopedRequest<number, GeminiReserveSetting, "required">()("host-admin:set-gemini-reserve"),
    getGeminiBatchKey: scopedQuery<GeminiBatchKeyStatus, "required">()("host-admin:get-gemini-batch-key"),
    setGeminiBatchKey: scopedRequest<string | null, GeminiBatchKeyStatus, "required">()(
      "host-admin:set-gemini-batch-key",
    ),
    getProviderEnvironment: scopedRequest<ProviderEnvironmentProvider, ProviderEnvironment, "required">()(
      "host-admin:get-provider-environment",
    ),
    setProviderEnvironment: scopedRequest<ProviderEnvironmentUpdate, ProviderEnvironment, "required">()(
      "host-admin:set-provider-environment",
    ),
    getModelVisibility: scopedRequest<AgentProviderRef, ProviderModelVisibility, "required">()(
      "host-admin:get-model-visibility",
    ),
    setModelVisibility: scopedRequest<ProviderModelVisibilityChange, ProviderModelVisibility, "required">()(
      "host-admin:set-model-visibility",
    ),
  },
  githubConnector: {
    status: request<undefined, GitHubConnectorStatus>()("github-connector:status"),
    connect: request<undefined, GitHubConnectorStatus>()("github-connector:connect"),
    cancel: request<undefined, GitHubConnectorStatus>()("github-connector:cancel"),
    disconnect: request<undefined, GitHubConnectorStatus>()("github-connector:disconnect"),
    repositories: request<undefined, GitHubConnectorRepositories>()("github-connector:repositories"),
    openVerification: request<undefined, void>()("github-connector:open-verification"),
    openInstall: request<undefined, void>()("github-connector:open-install"),
    changed: event<GitHubConnectorStatus>()("github-connector:changed"),
    hostStatus: scopedQuery<GitHubConnectorStatus, "required">()("github-connector:host-status"),
    hostConnect: scopedQuery<GitHubConnectorStatus, "required">()("github-connector:host-connect"),
    hostCancel: scopedQuery<GitHubConnectorStatus, "required">()("github-connector:host-cancel"),
    hostDisconnect: scopedQuery<GitHubConnectorStatus, "required">()("github-connector:host-disconnect"),
    hostRepositories: scopedQuery<GitHubConnectorRepositories, "required">()("github-connector:host-repositories"),
    hostOpenVerification: scopedQuery<void, "required">()("github-connector:host-open-verification"),
    hostOpenInstall: scopedQuery<void, "required">()("github-connector:host-open-install"),
  },
  bitwardenConnector: {
    status: request<undefined, BitwardenConnectorStatus>()("bitwarden-connector:status"),
    connect: request<string, BitwardenConnectorStatus>()("bitwarden-connector:connect"),
    disconnect: request<undefined, BitwardenConnectorStatus>()("bitwarden-connector:disconnect"),
    changed: event<BitwardenConnectorStatus>()("bitwarden-connector:changed"),
    hostStatus: scopedQuery<BitwardenConnectorStatus, "required">()("bitwarden-connector:host-status"),
    hostConnect: scopedRequest<BitwardenHostConnectInput, BitwardenConnectorStatus, "required">()(
      "bitwarden-connector:host-connect",
    ),
    hostDisconnect: scopedQuery<BitwardenConnectorStatus, "required">()("bitwarden-connector:host-disconnect"),
  },
  passwordManagers: {
    list: request<undefined, PasswordManagerStatus[]>()("password-managers:list"),
    connect: request<PasswordManagerConnectInput, PasswordManagerStatus>()("password-managers:connect"),
    cancel: request<PasswordManagerId, PasswordManagerStatus>()("password-managers:cancel"),
    disconnect: request<PasswordManagerId, PasswordManagerStatus>()("password-managers:disconnect"),
    openSignIn: request<PasswordManagerId, void>()("password-managers:open-sign-in"),
    changed: event<PasswordManagerStatus>()("password-managers:changed"),
    hostList: scopedQuery<PasswordManagerStatus[], "required">()("password-managers:host-list"),
    hostConnect: scopedRequest<PasswordManagerConnectInput, PasswordManagerStatus, "required">()(
      "password-managers:host-connect",
    ),
    hostCancel: scopedRequest<PasswordManagerId, PasswordManagerStatus, "required">()("password-managers:host-cancel"),
    hostDisconnect: scopedRequest<PasswordManagerId, PasswordManagerStatus, "required">()(
      "password-managers:host-disconnect",
    ),
    hostOpenSignIn: scopedRequest<PasswordManagerId, void, "required">()("password-managers:host-open-sign-in"),
  },
  linkAccount: {
    status: request<undefined, LinkAccountStatus>()("link-account:status"),
    connect: request<undefined, LinkAccountStatus>()("link-account:connect"),
    cancel: request<undefined, LinkAccountStatus>()("link-account:cancel"),
    disconnect: request<undefined, LinkAccountStatus>()("link-account:disconnect"),
    changed: event<LinkAccountStatus>()("link-account:changed"),
  },
  vault: {
    list: request<undefined, VaultState>()("vault:list"),
    save: request<VaultSaveInput, VaultState>()("vault:save"),
    delete: request<string, VaultState>()("vault:delete"),
    reveal: request<VaultSecretRequest, string>()("vault:reveal"),
    copy: request<VaultSecretRequest, void>()("vault:copy"),
    importCsv: request<undefined, VaultImportResult>()("vault:import-csv"),
    reset: request<undefined, VaultState>()("vault:reset"),
    codes: request<undefined, VaultTwoStepCodes>()("vault:codes"),
    changed: event<VaultState>()("vault:changed"),
    hostList: scopedQuery<VaultState, "required">()("vault:host-list"),
    hostSave: scopedRequest<VaultSaveInput, VaultState, "required">()("vault:host-save"),
    hostDelete: scopedRequest<string, VaultState, "required">()("vault:host-delete"),
    hostReveal: scopedRequest<VaultSecretRequest, string, "required">()("vault:host-reveal"),
    hostCopy: scopedRequest<VaultSecretRequest, void, "required">()("vault:host-copy"),
    hostReset: scopedQuery<VaultState, "required">()("vault:host-reset"),
    hostCodes: scopedQuery<VaultTwoStepCodes, "required">()("vault:host-codes"),
    hostImportCsv: scopedQuery<VaultImportResult, "required">()("vault:host-import-csv"),
  },
  onePasswordConnector: {
    status: request<undefined, OnePasswordConnectorStatus>()("onepassword-connector:status"),
    checkSetup: request<undefined, OnePasswordConnectorStatus>()("onepassword-connector:check-setup"),
    installCli: request<undefined, OnePasswordConnectorStatus>()("onepassword-connector:install-cli"),
    openApp: request<undefined, void>()("onepassword-connector:open-app"),
    connect: request<OnePasswordConnectInput, OnePasswordConnectorStatus>()("onepassword-connector:connect"),
    connectWithToken: request<string, OnePasswordConnectorStatus>()("onepassword-connector:connect-with-token"),
    cancel: request<undefined, OnePasswordConnectorStatus>()("onepassword-connector:cancel"),
    disconnect: request<undefined, OnePasswordConnectorStatus>()("onepassword-connector:disconnect"),
    changed: event<OnePasswordConnectorStatus>()("onepassword-connector:changed"),
    hostStatus: scopedQuery<OnePasswordConnectorStatus, "required">()("onepassword-connector:host-status"),
    hostConnectWithToken: scopedRequest<OnePasswordHostConnectInput, OnePasswordConnectorStatus, "required">()(
      "onepassword-connector:host-connect-with-token",
    ),
    hostDisconnect: scopedQuery<OnePasswordConnectorStatus, "required">()("onepassword-connector:host-disconnect"),
  },
  gmailConnector: {
    status: request<undefined, GmailConnectorStatus>()("gmail-connector:status"),
    connect: request<GmailConnectInput, GmailConnectorStatus>()("gmail-connector:connect"),
    disconnect: request<GmailAccountReference, GmailConnectorStatus>()("gmail-connector:disconnect"),
    check: request<GmailAccountReference, GmailConnectorStatus>()("gmail-connector:check"),
    setAgents: request<GmailAgentsInput, GmailConnectorStatus>()("gmail-connector:set-agents"),
    changed: event<GmailConnectorStatus>()("gmail-connector:changed"),
  },
  sessions: {
    list: request<undefined, SessionList>()("sessions:list"),
  },
  externalSessions: {
    list: request<ExternalSessionListInput, ExternalSessionList>()("external-sessions:list"),
    read: request<ExternalSessionReadInput, ExternalSessionTranscript>()("external-sessions:read"),
    continue: request<ExternalSessionContinueInput, ExternalSessionContinueResult>()("external-sessions:continue"),
    open: request<string, void>()("external-sessions:open"),
    update: request<ExternalSessionUpdateInput, void>()("external-sessions:update"),
    thread: request<ExternalSessionThreadInput, ExternalSessionThread>()("external-sessions:thread"),
    copy: request<string, ExternalSessionContinueResult>()("external-sessions:copy"),
    takeOver: request<string, ExternalSessionThread>()("external-sessions:take-over"),
  },
  routineFeed: {
    get: request<undefined, RoutineFeed>()("routine-feed:get"),
    create: request<undefined, RoutineFeed>()("routine-feed:create"),
    remove: request<undefined, RoutineFeed>()("routine-feed:remove"),
  },
  profile: {
    get: request<undefined, OwnerProfile>()("profile:get"),
    updateName: request<string, OwnerProfile>()("profile:update-name"),
    updateAvatar: request<AvatarImageInput | null, OwnerProfile>()("profile:update-avatar"),
    updateChatColor: request<AvatarColor | null, OwnerProfile>()("profile:update-chat-color"),
    changed: event<OwnerProfile>()("profile:changed"),
  },
  update: {
    getStatus: request<undefined, UpdateStatus>()("update:get-status"),
    check: request<undefined, UpdateStatus>()("update:check"),
    download: request<undefined, UpdateStatus>()("update:download"),
    install: request<undefined, UpdateStatus>()("update:install"),
    getPreference: request<undefined, UpdatePreference>()("update:get-preference"),
    setPreference: request<UpdatePreferenceChange, UpdatePreference>()("update:set-preference"),
    cancelScheduledRestart: request<undefined, UpdateStatus>()("update:cancel-scheduled-restart"),
    restartWhenIdle: request<IdleRestartTarget, UpdateStatus>()("update:restart-when-idle"),
    cancelIdleRestart: request<undefined, UpdateStatus>()("update:cancel-idle-restart"),
    restartNow: request<undefined, UpdateStatus>()("update:restart-now"),
    event: event<UpdateStatus>()("update:event"),
    preference: event<UpdatePreference>()("update:preference-event"),
  },
  notifications: {
    getPreference: request<undefined, NotificationPreference>()("notifications:get-preference"),
    setPreference: request<NotificationPreference, NotificationPreference>()("notifications:set-preference"),
    test: request<undefined, void>()("notifications:test"),
    openSettings: request<undefined, void>()("notifications:open-settings"),
    opened: event<NotificationOpenedEvent>()("notifications:opened-event"),
    workflowOpened: event<WorkflowNotificationOpenedEvent>()("notifications:workflow-opened-event"),
  },
  agent: {
    getStatus: scopedQuery<AgentStatus>()("agent:get-status"),
    getRuntimeSnapshot: scopedQuery<AgentRuntimeSnapshot | null>()("agent:get-runtime-snapshot"),
    getAnalytics: scopedRequest<AgentAnalyticsInput, AgentAnalytics | null, "required">()("agent:get-analytics"),
    getHostAnalytics: scopedRequest<HostAnalyticsInput, HostAnalytics | null, "required">()("host:get-analytics"),
    getUsage: scopedRequest<AccountUsageRequest | undefined, AccountUsage>()("agent:get-usage"),
    listModels: scopedQuery<ClientAgentModelOption[]>()("agent:list-models"),
    listAgents: scopedQuery<ClientAgentSummary[]>()("agent:list"),
    readAgentSessionSettings: scopedRequest<string, AgentSessionSettings>()("agent:session-settings:read"),
    setAgentSessionSetting: scopedRequest<SetAgentSessionSettingInput, AgentSessionSettings>()(
      "agent:session-settings:set",
    ),
    resetAgentSessionSetting: scopedRequest<ResetAgentSessionSettingInput, AgentSessionSettings>()(
      "agent:session-settings:reset",
    ),
    listInstalledSkills: scopedRequest<string, InstalledSkill[]>()("agent:list-installed-skills"),
    listChannels: scopedQuery<ChannelSummary[]>()("agent:channels:list"),
    readChannel: scopedRequest<ChannelReadInput, ChannelPage>()("agent:channels:read"),
    channelCommand: scopedRequest<ChannelCommand, Channel>()("agent:channels:command"),
    deleteChannel: scopedRequest<string, void>()("agent:channels:delete"),
    deleteChannelMessage: scopedRequest<DeleteChannelMessageInput, void>()("agent:channels:delete-message"),
    setChannelImage: scopedRequest<SetChannelImageInput, Channel>()("agent:channels:set-image"),
    clearChannelContext: scopedRequest<string, void>()("agent:channels:clear-context"),
    deleteChannelHistory: scopedRequest<string, void>()("agent:channels:delete-history"),
    compactChannelContext: scopedRequest<string, void>()("agent:channels:compact-context"),
    channelCompactAvailability: scopedRequest<string, ChannelCompactAvailability>()(
      "agent:channels:compact-availability",
    ),
    getSidebarLayout: scopedQuery<SidebarLayoutSnapshot>()("agent:get-sidebar-layout"),
    mutateSidebarLayout: scopedRequest<SidebarLayoutAction, SidebarLayoutSnapshot>()("agent:mutate-sidebar-layout"),
    getSidebarPins: scopedQuery<SidebarPinsSnapshot>()("agent:sidebar-pins:get"),
    setSidebarPins: scopedRequest<SetSidebarPinsInput, SidebarPinsSnapshot>()("agent:sidebar-pins:set"),
    seedSidebarPins: scopedRequest<SetSidebarPinsInput, SidebarPinsSnapshot>()("agent:sidebar-pins:seed"),
    listHiddenAgents: scopedQuery<HiddenAgentsSnapshot>()("agent:hidden:list"),
    setAgentHidden: scopedRequest<SetAgentHiddenInput, HiddenAgentsSnapshot>()("agent:hidden:set"),
    listAgentNotificationLevels: scopedQuery<AgentNotificationLevelsSnapshot>()("agent:notification-levels:list"),
    setAgentNotificationLevel: scopedRequest<SetAgentNotificationLevelInput, AgentNotificationLevelsSnapshot>()(
      "agent:notification-levels:set",
    ),
    setServerNotificationLevel: scopedRequest<SetOwnServerNotificationLevelInput, AgentNotificationLevelsSnapshot>()(
      "agent:notification-levels:set-server",
    ),
    generateProfile: scopedRequest<GenerateAgentProfileInput, AgentProfileDraft>()("agent:generate-profile"),
    saveProfile: scopedRequest<SaveAgentProfileInput, SaveAgentProfileResult>()("agent:save-profile"),
    askSideQuestion: scopedRequest<AskSideQuestionInput, string>()("agent:ask-side-question"),
    createAgent: scopedRequest<CreateAgentInput, ClientAgentSummary>()("agent:create"),
    duplicateAgent: scopedRequest<string, DuplicateAgentResult>()("agent:duplicate"),
    updateAgent: scopedRequest<UpdateAgentInput, ClientAgentSummary>()("agent:update"),
    setAvatar: scopedRequest<SetAgentAvatarInput, ClientAgentSummary>()("agent:set-avatar"),
    deleteAgent: scopedRequest<string, void>()("agent:delete"),
    readConversation: scopedRequest<string, ConversationWithReadState>()("agent:read-conversation"),
    readConversationPage: scopedRequest<ReadConversationPageInput, ConversationPage>()("agent:read-conversation-page"),
    searchConversationMessages: scopedRequest<SearchConversationMessagesInput, ConversationSearchPage>()(
      "agent:search-conversation-messages",
    ),
    openMessageLink: scopedRequest<OpenMessageLinkInput, McpSignInRelayPage | null>()("agent:open-message-link"),
    pasteMessageLink: scopedRequest<PasteMessageLinkInput, void>()("agent:paste-message-link"),
    cancelMessageLink: scopedRequest<CancelMessageLinkInput, void>()("agent:cancel-message-link"),
    searchConversationFiles: scopedRequest<SearchConversationFilesInput, ConversationFileSearchPage>()(
      "agent:search-conversation-files",
    ),
    listConversationReads: scopedQuery<Record<string, ConversationReadState>>()("agent:list-conversation-reads"),
    markConversationRead: scopedRequest<MarkConversationReadInput, ConversationReadState>()(
      "agent:mark-conversation-read",
    ),
    markConversationUnread: scopedRequest<MarkConversationUnreadInput, ConversationReadState>()(
      "agent:mark-conversation-unread",
    ),
    sendMessage: scopedRequest<SendMessageInput, QueuedMessageReceipt>()("agent:send-message"),
    setMessageReaction: scopedRequest<SetMessageReactionInput, void>()("agent:set-message-reaction"),
    deleteConversationMessage: scopedRequest<DeleteConversationMessageInput, void>()(
      "agent:delete-conversation-message",
    ),
    withdrawFeedback: scopedRequest<WithdrawFeedbackInput, WithdrawFeedbackResult>()("agent:withdraw-feedback"),
    listQueue: scopedRequest<string, QueueSnapshot>()("agent:list-queue"),
    listActiveQueues: scopedRequest<string[], AgentActiveQueues | null>()("agent:list-active-queues"),
    listWaits: scopedRequest<string, AgentWaitsSnapshot>()("agent:list-waits"),
    cancelWait: scopedRequest<CancelAgentWaitInput, void>()("agent:cancel-wait"),
    listPinnedMessages: scopedRequest<string, PinnedMessagesSnapshot>()("agent:list-pinned-messages"),
    setMessagePinned: scopedRequest<SetMessagePinnedInput, PinnedMessagesSnapshot>()("agent:set-message-pinned"),
    listTasks: scopedRequest<string, AgentTasksSnapshot>()("agent:tasks:list"),
    listArchivedTasks: scopedRequest<ListArchivedAgentTasksInput, ArchivedAgentTasksPage>()(
      "agent:tasks:list-archived",
    ),
    readTask: scopedRequest<AgentTaskInput, ConversationSnapshot>()("agent:tasks:read"),
    readTaskPage: scopedRequest<ReadAgentTaskPageInput, AgentTaskPage>()("agent:tasks:read-page"),
    readTaskAround: scopedRequest<ReadAgentTaskAroundInput, AgentTaskWindow>()("agent:tasks:read-around"),
    startTask: scopedRequest<StartAgentTaskInput, AgentTask>()("agent:tasks:start"),
    runQueuedMessageAsTask: scopedRequest<RunQueuedMessageAsTaskInput, AgentTask>()("agent:tasks:run-queued-message"),
    branchTask: scopedRequest<BranchAgentTaskInput, AgentTask>()("agent:tasks:branch"),
    stopTask: scopedRequest<AgentTaskInput, void>()("agent:tasks:stop"),
    closeTask: scopedRequest<AgentTaskInput, void>()("agent:tasks:close"),
    reopenTask: scopedRequest<AgentTaskInput, void>()("agent:tasks:reopen"),
    renameTask: scopedRequest<RenameAgentTaskInput, void>()("agent:tasks:rename"),
    deleteTask: scopedRequest<AgentTaskInput, void>()("agent:tasks:delete"),
    listTaskReads: scopedRequest<string, AgentTaskReadState[]>()("agent:tasks:reads"),
    markTaskRead: scopedRequest<MarkAgentTaskReadInput, AgentTaskReadState>()("agent:tasks:mark-read"),
    acknowledgeFailedTurn: scopedRequest<AcknowledgeFailedTurnInput, void>()("agent:acknowledge-failed-turn"),
    cancelQueuedMessage: scopedRequest<CancelQueuedMessageInput, void>()("agent:cancel-queued-message"),
    steerQueuedMessage: scopedRequest<SteerQueuedMessageInput, void>()("agent:steer-queued-message"),
    editQueuedMessage: scopedRequest<EditQueuedMessageInput, QueueSnapshot>()("agent:edit-queued-message"),
    updateQueuedMessage: scopedRequest<UpdateQueuedMessageInput, void>()("agent:update-queued-message"),
    reorderQueue: scopedRequest<ReorderQueueInput, void>()("agent:reorder-queue"),
    setQueuePaused: scopedRequest<SetQueuePausedInput, void>()("agent:set-queue-paused"),
    interrupt: scopedRequest<InterruptTurnInput, void>()("agent:interrupt"),
    stopBuilderRuns: scopedRequest<StopBuilderRunsInput, number>()("agent:stop-builder-runs"),
    clearContext: scopedRequest<string, void>()("agent:clear-context"),
    deleteHistory: scopedRequest<string, void>()("agent:delete-history"),
    compactContext: scopedRequest<string, void>()("agent:compact-context"),
    compactTaskContext: scopedRequest<AgentTaskInput, void>()("agent:tasks:compact-context"),
    respondToPrompt: scopedRequest<RespondToPromptInput, void>()("agent:respond-to-prompt"),
    respondToApproval: scopedRequest<RespondToApprovalInput, void>()("agent:respond-to-approval"),
    readPendingApproval: scopedRequest<ReadPendingApprovalInput, AgentApproval | null>()("agent:read-pending-approval"),
    readMediaApproval: scopedRequest<ReadMediaApprovalInput, MediaApprovalRead>()("agent:read-media-approval"),
    respondToMediaApproval: scopedRequest<RespondToMediaApprovalInput, void>()("agent:respond-to-media-approval"),
    listPendingPrompts: scopedQuery<AgentRuntimePrompt[]>()("agent:list-pending-prompts"),
    respondToBrowserSecret: scopedRequest<LocalBrowserSecretResponse, void>()("agent:respond-to-browser-secret"),
    respondToBrowserTakeover: scopedRequest<RespondToBrowserTakeoverInput, void>()("agent:respond-to-browser-takeover"),
    scopedEvent: event<ScopedAgentEvent>()("agent:event"),
  },
  agentMemories: {
    getMemorySelection: scopedRequest<string, AgentMemorySelectionState | null>()("agent:get-memory-selection"),
    setMemoryInclusion: scopedRequest<SetAgentMemoryInclusionInput, AgentMemorySelectionState>()(
      "agent:set-memory-inclusion",
    ),
    listMemories: scopedRequest<string, AgentMemory[]>()("agent:list-memories"),
    createMemory: scopedRequest<CreateAgentMemoryInput, AgentMemory>()("agent:create-memory"),
    updateMemory: scopedRequest<UpdateAgentMemoryInput, AgentMemory>()("agent:update-memory"),
    deleteMemory: scopedRequest<DeleteAgentMemoryInput, void>()("agent:delete-memory"),
    clearMemories: scopedRequest<string, void>()("agent:clear-memories"),
  },
  sharedTables: {
    listTables: scopedQuery<SharedTable[]>()("shared:list-tables"),
    deleteTable: scopedRequest<DeleteSharedTableInput, void>()("shared:delete-table"),
  },
  agentRoutines: {
    listRoutines: scopedRequest<string, Routine[]>()("agent:list-routines"),
    createRoutine: scopedRequest<CreateRoutineInput, Routine>()("agent:create-routine"),
    updateRoutine: scopedRequest<UpdateRoutineInput, Routine>()("agent:update-routine"),
    deleteRoutine: scopedRequest<DeleteRoutineInput, void>()("agent:delete-routine"),
    testRoutine: scopedRequest<TestRoutineInput, RoutineRun>()("agent:test-routine"),
    listRoutineRuns: scopedRequest<ListRoutineRunsInput, RoutineRun[]>()("agent:list-routine-runs"),
    automationRunCommand: scopedRequest<TestRoutineInput, string>()("agent:automation-run-command"),
    routineCalendar: scopedRequest<RoutineCalendarInput, RoutineCalendar>()("agent:routine-calendar"),
  },
  channelMemories: {
    listChannelMemories: scopedRequest<string, ChannelMemory[]>()("agent:channel-memories:list"),
    createChannelMemory: scopedRequest<CreateChannelMemoryInput, ChannelMemory>()("agent:channel-memories:create"),
    updateChannelMemory: scopedRequest<UpdateChannelMemoryInput, ChannelMemory>()("agent:channel-memories:update"),
    deleteChannelMemory: scopedRequest<DeleteChannelMemoryInput, void>()("agent:channel-memories:delete"),
    clearChannelMemories: scopedRequest<string, void>()("agent:channel-memories:clear"),
  },
  channelFolders: {
    listChannelFolders: scopedRequest<string, ChannelFolderList>()("agent:channel-folders:list"),
    chooseChannelFolder: request<string, ChannelFolderChange>()("agent:channel-folders:choose"),
    addChannelFolder: scopedRequest<ChannelFolderInput, ChannelFolderChange>()("agent:channel-folders:add"),
    removeChannelFolder: scopedRequest<ChannelFolderInput, ChannelFolderChange>()("agent:channel-folders:remove"),
    browseChannelFolders: scopedRequest<BrowseChannelFoldersInput, AgentFolderBrowse>()("agent:channel-folders:browse"),
  },
  channelRoutines: {
    listChannelRoutines: scopedRequest<string, ChannelRoutine[]>()("agent:channel-routines:list"),
    createChannelRoutine: scopedRequest<CreateChannelRoutineInput, ChannelRoutine>()("agent:channel-routines:create"),
    updateChannelRoutine: scopedRequest<UpdateChannelRoutineInput, ChannelRoutine>()("agent:channel-routines:update"),
    deleteChannelRoutine: scopedRequest<DeleteChannelRoutineInput, void>()("agent:channel-routines:delete"),
    testChannelRoutine: scopedRequest<TestChannelRoutineInput, ChannelRoutineRun>()("agent:channel-routines:test"),
    listChannelRoutineRuns: scopedRequest<ListChannelRoutineRunsInput, ChannelRoutineRun[]>()(
      "agent:channel-routines:runs",
    ),
  },
  workflows: {
    list: scopedQuery<WorkflowSummary[]>()("workflows:list"),
    get: scopedRequest<string, WorkflowDetail>()("workflows:get"),
    create: scopedRequest<CreateWorkflowInput, WorkflowDetail>()("workflows:create"),
    rename: scopedRequest<RenameWorkflowInput, WorkflowSummary>()("workflows:rename"),
    setPaused: scopedRequest<SetWorkflowPausedInput, WorkflowSummary>()("workflows:setPaused"),
    exportFile: scopedRequest<string, WorkflowFileSaveResult>()("workflows:export-file"),
    delete: scopedRequest<string, void>()("workflows:delete"),
    saveGraph: scopedRequest<SaveWorkflowGraphInput, WorkflowSaveResult>()("workflows:save-graph"),
    versions: scopedRequest<string, WorkflowVersion[]>()("workflows:versions"),
    versionGraph: scopedRequest<WorkflowVersionInput, WorkflowGraph>()("workflows:version-graph"),
    restoreVersion: scopedRequest<WorkflowVersionInput, WorkflowDetail>()("workflows:restore-version"),
    startRun: scopedRequest<StartWorkflowRunInput, WorkflowRunDetail>()("workflows:start-run"),
    runStep: scopedRequest<RunWorkflowStepInput, WorkflowStep>()("workflows:run-step"),
    stopStep: scopedRequest<string, void>()("workflows:stop-step"),
    stopRun: scopedRequest<string, void>()("workflows:stop-run"),
    retryStep: scopedRequest<RetryWorkflowStepInput, WorkflowStep>()("workflows:retry-step"),
    decide: scopedRequest<DecideWorkflowStepInput, void>()("workflows:decide"),
    runs: scopedRequest<WorkflowRunsInput, WorkflowRunPage>()("workflows:runs"),
    run: scopedRequest<string, WorkflowRunDetail>()("workflows:run"),
    stepSettings: scopedRequest<string, WorkflowStepSettings>()("workflows:step-settings"),
    rotateWebhookSecret: scopedRequest<WorkflowTriggerInput, WorkflowWebhookSecret>()(
      "workflows:rotate-webhook-secret",
    ),
    githubCatalog: scopedQuery<WorkflowGitHubCatalog>()("workflows:github-catalog"),
    githubOptions: scopedRequest<WorkflowGitHubRepositoryInput, WorkflowGitHubRepositoryOptions>()(
      "workflows:github-options",
    ),
    githubHistory: scopedRequest<string, WorkflowGitHubHistory>()("workflows:github-history"),
    githubRunLastEvent: scopedRequest<WorkflowGitHubLastEventInput, WorkflowRunDetail>()(
      "workflows:github-run-last-event",
    ),
    keepPicture: scopedRequest<string, string>()("workflows:keep-picture"),
    mediaProviders: scopedQuery<WorkflowMediaProviders>()("workflows:media-providers"),
    mediaCredits: scopedQuery<WorkflowMediaCredits>()("workflows:media-credits"),
    mediaCatalog: scopedQuery<WorkflowMediaCatalog>()("workflows:media-catalog"),
    mediaPrice: scopedRequest<WorkflowMediaPriceRequest, WorkflowMediaPrice>()("workflows:media-price"),
    folders: scopedQuery<WorkflowFoldersSnapshot>()("workflows:folders"),
    folderAction: scopedRequest<WorkflowFolderAction, WorkflowFoldersSnapshot>()("workflows:folder-action"),
  },
  crm: {
    overview: scopedQuery<CrmOverview>()("crm:overview"),
    customers: scopedRequest<CrmCustomerPageInput, CrmCustomerPage>()("crm:customers"),
    payments: scopedRequest<CrmPaymentPageInput, CrmPaymentPage>()("crm:payments"),
    activity: scopedRequest<CrmActivityPageInput, CrmActivityPage>()("crm:activity"),
    apply: scopedRequest<CrmChange, CrmApplyResult>()("crm:apply"),
    sourceConnect: scopedRequest<CrmSourceConnectInput, CrmApplyResult>()("crm:source-connect"),
    sourceDisconnect: scopedRequest<CrmSourceInput, CrmApplyResult>()("crm:source-disconnect"),
    sourceSync: scopedRequest<CrmSourceInput, CrmApplyResult>()("crm:source-sync"),
    settings: scopedQuery<CrmSettings>()("crm:settings"),
    setSettings: scopedRequest<CrmSettings, CrmSettings>()("crm:set-settings"),
  },
  agentAttachments: {
    importAttachmentData: scopedRequest<AttachmentDataInput[], DraftAttachment[]>()("agent:import-attachment-data"),
    chooseAttachments: scopedRequest<ChooseAttachmentsInput, DraftAttachment[]>()("agent:choose-attachments"),
    discardDraftAttachment: scopedRequest<string, void>()("agent:discard-draft-attachment"),
    downloadAttachments: scopedRequest<DownloadAttachmentsInput, void>()("agent:download-attachments"),
    openAttachment: scopedRequest<OpenAttachmentInput, void>()("agent:open-attachment"),
    openSharedFile: scopedRequest<OpenSharedFileInput, void>()("agent:open-shared-file"),
    openWorkspaceFile: scopedRequest<OpenWorkspaceFileInput, void>()("agent:open-workspace-file"),
    previewSharedFile: scopedRequest<PreviewSharedFileInput, FilePreview>()("agent:preview-shared-file"),
    previewWorkspaceFile: scopedRequest<PreviewWorkspaceFileInput, FilePreview>()("agent:preview-workspace-file"),
    releaseFilePreview: request<string, void>()("agent:release-file-preview"),
    addPreviewPage: request<string, string | null>()("agent:add-preview-page"),
    listWorkspaceDirectory: scopedRequest<OpenWorkspaceFileInput, WorkspaceDirectory>()(
      "agent:list-workspace-directory",
    ),
  },
  agentFolders: {
    listAgentFolders: scopedRequest<string, AgentFolderList>()("agent:folders:list"),
    chooseAgentFolder: request<ChooseAgentFolderInput, AgentFolderChange>()("agent:folders:choose"),
    addAgentFolder: scopedRequest<AddAgentFolderInput, AgentFolderChange>()("agent:folders:add"),
    removeAgentFolder: scopedRequest<AgentFolderInput, AgentFolderChange>()("agent:folders:remove"),
    chooseAgentExclusion: request<string, AgentExclusionChange>()("agent:folders:exclusions:choose"),
    addAgentExclusion: scopedRequest<AgentFolderInput, AgentExclusionChange>()("agent:folders:exclusions:add"),
    removeAgentExclusion: scopedRequest<AgentFolderInput, AgentExclusionChange>()("agent:folders:exclusions:remove"),
    browseAgentFolders: scopedRequest<BrowseAgentFoldersInput, AgentFolderBrowse>()("agent:folders:browse"),
  },
  agentInstructions: {
    readAgentInstructions: scopedRequest<string, AgentInstructionsFile>()("agent:instructions:read"),
    saveAgentInstructions: scopedRequest<SaveAgentInstructionsInput, AgentInstructionsFile>()(
      "agent:instructions:save",
    ),
    revealAgentInstructions: request<string, void>()("agent:instructions:reveal"),
  },
  attachmentImports: {
    importAttachments: scopedRequest<ImportAttachmentsInput, DraftAttachment[]>()("agent:import-attachments"),
    importProgress: event<AttachmentImportProgress>()("agent:attachment-import-progress"),
  },
  browser: {
    open: request<BrowserOpenInput, BrowserTab>()("browser:open"),
    activate: request<string, void>()("browser:activate"),
    navigate: request<BrowserNavigateInput, void>()("browser:navigate"),
    reload: request<string, void>()("browser:reload"),
    stop: request<string, void>()("browser:stop"),
    close: request<string, void>()("browser:close"),
    takeControl: request<string, void>()("browser:take-control"),
    releaseControl: request<string, void>()("browser:release-control"),
    answerPermission: request<BrowserPermissionAnswer, void>()("browser:answer-permission"),
    startTeach: request<string, void>()("browser:teach-start"),
    stopTeach: request<BrowserTeachStopInput, BrowserTeachStep[]>()("browser:teach-stop"),
    listTabs: request<undefined, BrowserTab[]>()("browser:list-tabs"),
    getDisplayState: request<undefined, BrowserDisplayState>()("browser:get-display-state"),
    getControlState: request<undefined, BrowserControlState>()("browser:get-control-state"),
    capturePreview: request<string, BrowserPreview>()("browser:capture-preview"),
    setVisible: request<BrowserVisibilityInput, void>()("browser:set-visible"),
    displayState: event<BrowserDisplayState>()("browser:display-state-event"),
    openPictureInPicture: request<BrowserBounds | undefined, BrowserBounds>()("browser:picture-in-picture-open"),
    closePictureInPicture: request<undefined, void>()("browser:picture-in-picture-close"),
    dockPictureInPicture: request<undefined, void>()("browser:picture-in-picture-dock"),
    hidePictureInPicture: request<undefined, void>()("browser:picture-in-picture-hide"),
    pictureInPictureEvent: event<BrowserPictureInPictureEvent>()("browser:picture-in-picture-event"),
    openWindow: request<BrowserBounds | undefined, BrowserBounds>()("browser:window-open"),
    closeWindow: request<undefined, void>()("browser:window-close"),
    focusWindow: request<undefined, void>()("browser:window-focus"),
    dockWindow: request<undefined, void>()("browser:window-dock"),
    publishWindowModel: request<BrowserWindowModel, void>()("browser:window-model-publish"),
    getWindowModel: request<undefined, BrowserWindowModel | null>()("browser:window-model-get"),
    sendWindowAction: request<BrowserWindowAction, void>()("browser:window-action"),
    windowModel: event<BrowserWindowModel>()("browser:window-model-event"),
    windowEvent: event<BrowserWindowEvent>()("browser:window-event"),
    answerHttpSignIn: request<BrowserHttpSignInInput, void>()("browser:http-sign-in-answer"),
  },
  agentAdmin: {
    getAgentHostSettings: scopedRequest<string, AgentHostSettings>()("agent:admin:get-host-settings"),
    updateAgentHostSettings: scopedRequest<UpdateAgentHostSettingsInput, AgentHostSettings>()(
      "agent:admin:update-host-settings",
    ),
    getAgentBackupModels: scopedRequest<string, AgentBackupModelSettings>()("agent:admin:get-backup-models"),
    updateAgentBackupModels: scopedRequest<UpdateAgentBackupModelsInput, AgentBackupModelSettings>()(
      "agent:admin:update-backup-models",
    ),
    getAgentNewChat: scopedRequest<string, AgentNewChatSettings>()("agent:admin:get-new-chat"),
    updateAgentNewChat: scopedRequest<UpdateAgentNewChatInput, AgentNewChatSettings>()("agent:admin:update-new-chat"),
    getAgentPlanCard: scopedRequest<string, AgentPlanCardSettings>()("agent:admin:get-plan-card"),
    updateAgentPlanCard: scopedRequest<UpdateAgentPlanCardInput, AgentPlanCardSettings>()(
      "agent:admin:update-plan-card",
    ),
    getAgentBuiltinMemory: scopedRequest<string, AgentBuiltinMemorySettings>()("agent:admin:get-builtin-memory"),
    updateAgentBuiltinMemory: scopedRequest<UpdateAgentBuiltinMemoryInput, AgentBuiltinMemorySettings>()(
      "agent:admin:update-builtin-memory",
    ),
    getAgentFastMode: scopedRequest<string, AgentFastModeSettings>()("agent:admin:get-fast-mode"),
    updateAgentFastMode: scopedRequest<UpdateAgentFastModeInput, AgentFastModeSettings>()(
      "agent:admin:update-fast-mode",
    ),
    listBrowserProfiles: scopedQuery<BrowserProfileList>()("agent:admin:list-browser-profiles"),
    createBrowserProfile: scopedRequest<string, BrowserProfileSummary>()("agent:admin:create-browser-profile"),
    updateBrowserProfile: scopedRequest<UpdateBrowserProfileInput, BrowserProfileSummary>()(
      "agent:admin:edit-browser-profile",
    ),
    clearBrowserData: scopedRequest<ClearBrowserDataInput, void>()("agent:admin:clear-browser-data"),
    deleteBrowserProfile: scopedRequest<string, void>()("agent:admin:delete-browser-profile"),
    getAgentBrowserProfile: scopedRequest<string, AgentBrowserProfile>()("agent:admin:get-browser-profile"),
    updateAgentBrowserProfile: scopedRequest<UpdateAgentBrowserProfileInput, AgentBrowserProfile>()(
      "agent:admin:update-browser-profile",
    ),
    getAgentDefaultsOverview: scopedQuery<AgentDefaultsOverview, "required">()("agent:admin:get-agent-defaults"),
    updateAgentDefaultsOverview: scopedRequest<UpdateAgentDefaultsInput, AgentDefaultsOverview, "required">()(
      "agent:admin:update-agent-defaults",
    ),
    setAgentDefaultChoice: scopedRequest<SetAgentDefaultChoiceInput, AgentDefaultsOverview, "required">()(
      "agent:admin:set-agent-default-choice",
    ),
    listBrowserProxies: scopedQuery<BrowserProxyList | null>()("agent:admin:list-browser-proxies"),
    saveBrowserProxy: scopedRequest<SaveBrowserProxyInput, BrowserProxySummary>()("agent:admin:save-browser-proxy"),
    deleteBrowserProxy: scopedRequest<DeleteBrowserProxyInput, void>()("agent:admin:delete-browser-proxy"),
    setBrowserProfileProxy: scopedRequest<SetBrowserProfileProxyInput, void>()("agent:admin:set-browser-profile-proxy"),
    getBrowserComputerSharing: scopedQuery<BrowserComputerSharing | null>()("agent:admin:get-browser-computer-sharing"),
    setBrowserComputerSharing: scopedRequest<BrowserComputerSharing, void>()(
      "agent:admin:set-browser-computer-sharing",
    ),
    listBrowserTabProfiles: scopedQuery<BrowserTabProfile[]>()("agent:admin:list-browser-tab-profiles"),
    getAgentAdminSettings: scopedRequest<string, AgentAdminSettings>()("agent:admin:get-settings"),
    updateAgentAdminSettings: scopedRequest<UpdateAgentAdminSettingsInput, AgentAdminSettings>()(
      "agent:admin:update-settings",
    ),
    listAgentSkills: scopedRequest<string, InstalledSkill[], "required">()("agent:admin:list-skills"),
    installAgentSkill: scopedRequest<InstallSkillInput, InstalledSkill, "required">()("agent:admin:install-skill"),
    uninstallAgentSkill: scopedRequest<UninstallSkillInput, void, "required">()("agent:admin:uninstall-skill"),
    setAgentSkillEnabled: scopedRequest<SetEnabledSkillInput, InstalledSkill, "required">()(
      "agent:admin:set-skill-enabled",
    ),
    readGithubSkills: scopedRequest<string, GithubSkillSource, "required">()("agent:admin:read-github-skills"),
  },
  mcpServers: {
    listMcpServers: scopedQuery<McpServerConfig[], "required">()("servers:mcp:list"),
    saveMcpServer: scopedRequest<SaveMcpServerInput, McpServerConfig[], "required">()("servers:mcp:save"),
    removeMcpServer: scopedRequest<RemoveMcpServerInput, McpServerConfig[], "required">()("servers:mcp:remove"),
    setMcpServerEnabled: scopedRequest<SetMcpServerEnabledInput, McpServerConfig[], "required">()(
      "servers:mcp:set-enabled",
    ),
    testMcpServer: scopedRequest<TestMcpServerInput, McpTestResult, "required">()("servers:mcp:test"),
    signInMcpServer: scopedRequest<TestMcpServerInput, McpTestResult, "required">()("servers:mcp:sign-in"),
    completeMcpSignInRelay: scopedRequest<CompleteMcpSignInRelayInput, void, "required">()(
      "servers:mcp:complete-sign-in-relay",
    ),
    cancelMcpSignIn: scopedRequest<CancelMcpSignInInput, void, "required">()("servers:mcp:cancel-sign-in"),
    copyMcpSignInLink: scopedRequest<CancelMcpSignInInput, void, "required">()("servers:mcp:copy-sign-in-link"),
    signOutMcpServer: scopedRequest<SignOutMcpServerInput, McpSignInState[], "required">()("servers:mcp:sign-out"),
    listMcpSignIns: scopedQuery<McpSignInState[], "required">()("servers:mcp:list-sign-ins"),
    mcpSignInApp: scopedRequest<McpSignInAppInput, McpSignInAppState, "required">()("servers:mcp:sign-in-app"),
    saveMcpSignInApp: scopedRequest<SaveMcpSignInAppInput, McpSignInAppState, "required">()(
      "servers:mcp:save-sign-in-app",
    ),
    removeMcpSignInApp: scopedRequest<McpSignInAppInput, McpSignInAppState, "required">()(
      "servers:mcp:remove-sign-in-app",
    ),
    getMcpAccess: scopedQuery<McpAccessSnapshot, "required">()("servers:mcp:get-access"),
    setMcpAccess: scopedRequest<SetMcpAccessInput, McpAccessSnapshot, "required">()("servers:mcp:set-access"),
  },
  storage: {
    getUsage: scopedRequest<GetStorageUsageInput, StorageUsage | null, "required">()("storage:get-usage"),
    getDisk: scopedQuery<StorageDisk | null, "required">()("storage:get-disk"),
    getMachineMetrics: scopedQuery<MachineMetrics | null, "required">()("storage:get-machine-metrics"),
    deleteFile: scopedRequest<DeleteStoredFileInput, void, "required">()("storage:delete-file"),
    clear: scopedRequest<ClearStorageInput, void, "required">()("storage:clear"),
    openFile: scopedRequest<OpenStoredFileInput, void, "required">()("storage:open-file"),
    openLocation: request<OpenStorageLocationInput, void>()("storage:open-location"),
    getLibraryFolders: scopedQuery<LibraryFoldersSnapshot | null, "required">()("storage:get-library-folders"),
    changeLibraryFolders: scopedRequest<LibraryFolderAction, LibraryFoldersSnapshot, "required">()(
      "storage:change-library-folders",
    ),
    getRemovableRuntimes: request<undefined, RemovableRuntimes>()("storage:get-removable-runtimes"),
    removeRemovableRuntimes: request<undefined, RemovableRuntimes>()("storage:remove-removable-runtimes"),
  },
  agentImport: {
    choose: scopedQuery<AgentImportPreview | null, "required">()("agent-import:choose"),
    apply: scopedRequest<ApplyAgentImportInput, AgentImportResult, "required">()("agent-import:apply"),
    discard: scopedRequest<string, void, "required">()("agent-import:discard"),
    readSkill: request<AgentImportSkillSource, string>()("agent-import:read-skill"),
    saveSkill: request<AgentImportSkillSource, ExportResult>()("agent-import:save-skill"),
    readHermes: scopedQuery<HermesImportPreview | null, "required">()("agent-import:read-hermes"),
    chooseHermes: request<undefined, HermesImportPreview | null>()("agent-import:choose-hermes"),
    applyHermes: scopedRequest<ApplyHermesImportInput, AgentImportResult, "required">()("agent-import:apply-hermes"),
    discardHermes: scopedRequest<string, void, "required">()("agent-import:discard-hermes"),
  },
  instanceTransfer: {
    summary: scopedQuery<InstanceTransferSummary, "required">()("instance-transfer:summary"),
    export: scopedRequest<ExportInstanceInput, InstanceExportResult, "required">()("instance-transfer:export"),
    showExport: request<undefined, void>()("instance-transfer:show-export"),
    choose: scopedQuery<InstanceTransferPreview | null, "required">()("instance-transfer:choose"),
    apply: scopedRequest<ApplyInstanceTransferInput, InstanceTransferResult, "required">()("instance-transfer:apply"),
    discard: scopedRequest<string, void, "required">()("instance-transfer:discard"),
  },
  plugins: {
    takePendingListing: request<undefined, string | null>()("plugins:take-pending-listing"),
    openListing: event<string>()("plugins:open-listing"),
  },
  events: {
    getStatus: scopedQuery<EventStatus, "required">()("events:get-status"),
    listRoutines: scopedRequest<ListEventRoutinesInput, EventRoutine[], "required">()("events:list-routines"),
    saveRoutine: scopedRequest<SaveEventRoutineInput, SaveEventRoutineResult, "required">()("events:save-routine"),
    deleteRoutine: scopedRequest<EventRoutineRef, void, "required">()("events:delete-routine"),
    testRoutine: scopedRequest<EventRoutineRef, void, "required">()("events:test-routine"),
    rotateSecret: scopedRequest<EventRoutineRef, WebhookSecret, "required">()("events:rotate-secret"),
    setSecret: scopedRequest<SetWebhookSecretInput, void, "required">()("events:set-secret"),
    giveSecretToAgent: scopedRequest<EventRoutineRef, AgentWebhookSecret, "required">()("events:give-secret-to-agent"),
    sendTestEvent: scopedRequest<EventRoutineRef, WebhookTestResult, "required">()("events:send-test-event"),
    listActivity: scopedRequest<ListEventActivityInput, EventActivity[], "required">()("events:list-activity"),
  },
} as const;

const DESKTOP_ONLY: ReadonlySet<string> = new Set([
  IPC_ENDPOINTS.mcpServers.saveMcpServer.channel,
  IPC_ENDPOINTS.mcpServers.testMcpServer.channel,
  IPC_ENDPOINTS.customAgents.save.channel,
  IPC_ENDPOINTS.customAgents.check.channel,
  IPC_ENDPOINTS.vault.reveal.channel,
  IPC_ENDPOINTS.vault.hostReveal.channel,
  IPC_ENDPOINTS.vault.reset.channel,
  IPC_ENDPOINTS.vault.hostReset.channel,
  IPC_ENDPOINTS.maintenance.exportData.channel,
  IPC_ENDPOINTS.computers.answerMacStep.channel,
  IPC_ENDPOINTS.computers.stopMacStep.channel,
]);

export function isDesktopOnlyRequest(channel: string): boolean {
  return DESKTOP_ONLY.has(channel);
}

export type IpcEndpoints = typeof IPC_ENDPOINTS;

export const IPC_GROUP_PATHS = {
  app: "",
  maintenance: "maintenance",
  providers: "",
  providerRuntimes: "providerRuntimes",
  voice: "voice",
  dynamicIsland: "dynamicIsland",
  browserDock: "browserDock",
  agentDock: "agentDock",
  computerUse: "computerUse",
  macAutomation: "macAutomation",
  screenshots: "screenshots",
  marionLife: "marionLife",
  phoneAccess: "phoneAccess",
  computers: "computers",
  missions: "missions",
  marionCode: "marionCode",
  webhookRelay: "webhookRelay",
  messagingGateways: "messagingGateways",
  linuxComputer: "linuxComputer",
  taskTeach: "taskTeach",
  learning: "learning",
  marionImport: "marionImport",
  billing: "billing",
  marionStats: "marionStats",
  backgroundProcesses: "backgroundProcesses",
  skills: "skills",
  customProviders: "customProviders",
  providerDetection: "providerDetection",
  customAgents: "customAgents",
  acpRegistry: "acpRegistry",
  providerAdmin: "providerAdmin",
  hostAdmin: "hostAdmin",
  githubConnector: "githubConnector",
  onePasswordConnector: "onePasswordConnector",
  bitwardenConnector: "bitwardenConnector",
  gmailConnector: "gmailConnector",
  passwordManagers: "passwordManagers",
  linkAccount: "linkAccount",
  vault: "vault",
  sessions: "sessions",
  externalSessions: "externalSessions",
  routineFeed: "routineFeed",
  workflows: "workflows",
  crm: "crm",
  profile: "profile",
  update: "update",
  notifications: "notifications",
  agent: "agent",
  agentMemories: "agent",
  sharedTables: "agent",
  agentRoutines: "agent",
  channelMemories: "agent",
  channelRoutines: "agent",
  channelFolders: "agent",
  agentAttachments: "agent",
  agentFolders: "agent",
  agentInstructions: "agent",
  attachmentImports: null,
  browser: "browser",
  agentAdmin: "agent",
  mcpServers: "agent",
  storage: "storage",
  agentImport: "agentImport",
  instanceTransfer: "instanceTransfer",
  plugins: "plugins",
  events: "events",
} as const satisfies { readonly [Group in keyof IpcEndpoints]: string | null };

export type IpcGroupName = keyof IpcEndpoints;
type IpcGroupPaths = typeof IPC_GROUP_PATHS;

type OptionalArgs<Payload> = [Payload] extends [undefined]
  ? []
  : undefined extends Payload
    ? [input?: Exclude<Payload, undefined>]
    : [input: Payload];

type ServerArgs<Server> = [Server] extends ["required"] ? [serverId: string] : [serverId?: string];

type ScopedArgs<Inner, Server> = [Inner] extends [null]
  ? ServerArgs<Server>
  : [...OptionalArgs<Inner>, ...ServerArgs<Server>];

type Invoke<Endpoint> =
  Endpoint extends ScopedRequestEndpoint<string, infer Inner, infer Result, infer Server>
    ? (...args: ScopedArgs<Inner, Server>) => Promise<Result>
    : Endpoint extends RequestEndpoint<string, infer Payload, infer Result>
      ? [Payload] extends [Untyped]
        ? never
        : (...args: OptionalArgs<Payload>) => Promise<Result>
      : never;

type Subscribe<Endpoint> =
  Endpoint extends EventEndpoint<string, infer Payload>
    ? (listener: [Payload] extends [undefined] ? () => void : (payload: Payload) => void) => () => void
    : never;

type MethodName<Key extends string, Endpoint> = Endpoint extends EventEndpoint ? `on${Capitalize<Key>}` : Key;

export type GroupApi<Group extends IpcEndpointGroup> = {
  -readonly [Key in keyof Group & string as MethodName<Key, Group[Key]>]: Group[Key] extends EventEndpoint
    ? Subscribe<Group[Key]>
    : Invoke<Group[Key]>;
};

type GroupsAt<Path extends string> = {
  [Group in IpcGroupName]: IpcGroupPaths[Group] extends Path ? Group : never;
}[IpcGroupName];

type UnionToIntersection<Union> = (Union extends unknown ? (value: Union) => void : never) extends (
  value: infer Intersection,
) => void
  ? Intersection
  : never;

type GroupApis<Group extends IpcGroupName> = Group extends IpcGroupName ? GroupApi<IpcEndpoints[Group]> : never;

export type PathApi<Path extends string> = UnionToIntersection<GroupApis<GroupsAt<Path>>>;

type NestedPath = Exclude<IpcGroupPaths[IpcGroupName], "" | null>;

export type BridgedDesktopApi = PathApi<""> & { [Path in NestedPath]: PathApi<Path> };

export function groupApiMethodName(key: string, endpoint: IpcEndpoint): string {
  return endpoint.kind === "event" ? `on${key.charAt(0).toUpperCase()}${key.slice(1)}` : key;
}
