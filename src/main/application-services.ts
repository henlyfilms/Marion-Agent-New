import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { homedir, hostname, tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isKeyOnlyProvider, isManagedRuntimeProvider } from "@marion/contracts/agent-providers";
import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import type {
  AgentStatus,
  AppVariant,
  BrowserDisplayState,
  CapabilityState,
  ComputerUseState,
  LocalMemorySnapshot,
  OwnerProfile,
  ProviderRuntimeSnapshot,
  SpeechModelStatus,
  VoiceModelStatus,
  VoiceServerSettings,
  VoiceStreamTranscript,
} from "@marion/contracts/ipc";
import {
  accountSessionUsage,
  agentBrowserProfile,
  agentComputerUseEnabled,
  agentMemoryEnabled,
  DEFAULT_APP_LANGUAGE,
  DEFAULT_DYNAMIC_ISLAND_PREFERENCE,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  defaultVoiceSettings,
  IPC_ENDPOINTS,
  isBuiltInSkill,
  isGroqVoiceModelId,
  isLocalVoiceModelId,
  isManagedToolRuntime,
  isProviderEnvironmentProvider,
  isUpdateBusyPhase,
  LINUX_COMPUTER_IMAGE,
  LOCAL_OWNER_ID,
  LOCAL_SERVER_ID,
  latestTurnAnswer,
  MARION_LIFE_ENDPOINT,
  MARION_LIFE_MCP_SERVER_ID,
  QUOTA_FLOOR_FILE_ENV,
  QUOTA_FLOOR_STATE_FILE,
} from "@marion/contracts/ipc";
import { isPhoneValue } from "@marion/contracts/phone-wire";
import { isValidSemver } from "@marion/contracts/release-version";
import { localeDirection } from "@marion/i18n";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, redactSecrets, toLogValue } from "@marion/logging";
import { Effect, Fiber, Schema, Semaphore } from "effect";
import {
  app,
  autoUpdater,
  BrowserWindow,
  desktopCapturer,
  type Input,
  Menu,
  nativeImage,
  net,
  powerMonitor,
  powerSaveBlocker,
  screen,
  session,
  shell,
  systemPreferences,
} from "electron";
import { antigravityGeminiHome } from "../backend/acp-flavor-antigravity";
import { toAgentRemovalFailed } from "../backend/agent/agent-removal";
import type { BillingToolHost } from "../backend/agent/billing-tool";
import { BUILDER_SKILLS_FOLDER } from "../backend/agent/builder-skills";
import { builderEngineProviders, CODER_DEFAULTS } from "../backend/agent/coder-relay-rules";
import { namesSameOllamaModel } from "../backend/agent/local-model-load";
import { setMacStepHost } from "../backend/agent/mac-step-tool";
import { toMcpGatewayFailed } from "../backend/agent/mcp-gateway";
import { ProviderAccountStore } from "../backend/agent/provider-account-store";
import { QuotaFloorGuard } from "../backend/agent/quota-floor-guard";
import { ToolOperationFailed } from "../backend/agent/tool-operation";
import { AgentApiKeys } from "../backend/agent-api-keys";
import { AgentDatabaseSupervisor } from "../backend/agent-data/agent-database-supervisor";
import { AgentTables } from "../backend/agent-data/agent-tables";
import { AgentMemoryStore } from "../backend/agent-memory-store";
import { AgentRoutineStore } from "../backend/agent-routine-store";
import { AgentLifecycleFailed, AgentService } from "../backend/agent-service";
import { AgentStore } from "../backend/agent-store";
import { AgentThreadStore } from "../backend/agent-threads/agent-thread-store";
import { withAutomaticOllama } from "../backend/automatic-ollama";
import { type BrowserAgentChat, BrowserHost } from "../backend/browser-host";
import { BrowserProfileStore } from "../backend/browser-profiles/browser-profile-store";
import { BrowserProxyStore } from "../backend/browser-profiles/browser-proxy-store";
import { claudeConfigDirectory } from "../backend/claude-history";
import { agentLaunchPath, loginSearchPath } from "../backend/cli";
import { type CrmHandle, createCrm } from "../backend/crm/crm";
import { CrmError } from "../backend/crm/crm-handle";
import { stripeSource } from "../backend/crm/crm-stripe";
import { diskRestoreEnded, diskRestoring } from "../backend/disk-restore";
import { runCauseEffect } from "../backend/effect-boundary";
import type { ExternalSessions } from "../backend/external-sessions/external-sessions";
import { GmailService } from "../backend/gmail/gmail-service";
import { embeddingRefusal } from "../backend/learning/embedder";
import { OllamaEmbedder } from "../backend/learning/ollama-embedder";
import { LIBRARY_FOLDERS_FILE, LibraryFoldersStore } from "../backend/library-folders-store";
import { spawnDockerCli } from "../backend/linux-computer/docker-cli";
import { makeDockerRuntime } from "../backend/linux-computer/docker-runtime";
import { logFailure } from "../backend/log-failures";
import { MailboxStore } from "../backend/mailbox-store";
import { MarionDatabase } from "../backend/marion-database";
import { MarionStatsStore } from "../backend/marion-stats/marion-stats-store";
import { McpOAuth } from "../backend/mcp-oauth-provider";
import { GatewayCredentialStore } from "../backend/messaging-gateways/gateway-credential-store";
import { GatewayStore } from "../backend/messaging-gateways/gateway-store";
import { gatewayAgentPort, gatewayDrivers } from "../backend/messaging-gateways/gateway-wiring";
import { MessagingGateways } from "../backend/messaging-gateways/messaging-gateways";
import { ollamaInUse } from "../backend/ollama-activity";
import { checkOllamaServer, ollamaServerAddress } from "../backend/ollama-server";
import { PASSWORD_MANAGER_BRANDS } from "../backend/password-vault";
import { passwordVaultRouter } from "../backend/password-vault-router";
import { perfTime } from "../backend/perf-probe-hooks";
import { codexHomeDirectory } from "../backend/process-confinement";
import { sweepProviderTemp } from "../backend/provider-temp";
import { routineFlowRoutines } from "../backend/routine-flows/routine-flow-routines";
import { RoutineFlowStore } from "../backend/routine-flows/routine-flow-store";
import { createRoutineFlows, routineFlowNoticeEvent } from "../backend/routine-flows/routine-flows";
import { SidebarLayoutStore } from "../backend/sidebar-layout-store";
import { StorageUsageScanner, StorageUsageService } from "../backend/storage-usage";
import { cuaMacTeachPort, macTeachMonitor } from "../backend/task-teach/teach-mac-monitor";
import { taskTeachMacroRunner } from "../backend/task-teach/teach-macro-runner";
import { TaskTeachRecorder } from "../backend/task-teach/teach-recorder";
import { UserBrowsingLog } from "../backend/user-browsing-log";
import { WORKFLOW_FOLDERS_FILE, WorkflowFoldersStore } from "../backend/workflow-folders-store";
import { clearFlatBackground } from "../backend/workflows/flat-background";
import { workflowFileOwners } from "../backend/workflows/workflow-file-owners";
import { WorkflowGitHubStore } from "../backend/workflows/workflow-github-store";
import { WorkflowRunStore } from "../backend/workflows/workflow-run-store";
import { WorkflowStore } from "../backend/workflows/workflow-store";
import { WorkflowTriggers, workflowScheduleDueAt } from "../backend/workflows/workflow-triggers";
import {
  createWorkflows,
  type WorkflowNotice,
  type WorkflowsHandle,
  workflowNoticeEvent,
} from "../backend/workflows/workflows";
import { type AcpRegistry, createAcpRegistry } from "./acp-registry";
import { type AgentAdminSettingsService, createAgentAdminSettings } from "./agent-admin-settings";
import { checkDatabaseIntegrityInHost, spawnAgentDatabaseHost } from "./agent-database-host-process";
import {
  type AgentDefaultsPreferenceStore,
  createAgentDefaultsPreferenceStore,
} from "./agent-defaults-preference-store";
import { type AgentDefaultsSettingsService, createAgentDefaultsSettings } from "./agent-defaults-settings";
import { agentDisplayEnvironment, hasSeparateAgentDisplay } from "./agent-display";
import { AgentDockFailed, AgentDockWindowController, toAgentDockFailed } from "./agent-dock-window";
import { type AgentFolders, createAgentFolders } from "./agent-folders";
import { type AgentHostSettingsService, createAgentHostSettings } from "./agent-host-settings";
import { compactScreenshot, fitImageForAgent } from "./agent-image-fit";
import { AgentImportService } from "./agent-import-service";
import { AgentInitializationGate } from "./agent-initialization";
import { type AgentInstructionsFiles, createAgentInstructionsFiles } from "./agent-instructions-files";
import {
  AgentMemoryLimitPreferenceStore,
  type AgentMemoryLimitSetting,
  reloadingAgentMemoryLimit,
} from "./agent-memory-limit-preference-store";
import { AgentNotificationLevelStore, OWNER_NOTIFICATION_KEY } from "./agent-notification-level-store";
import { AppBehaviorService } from "./app-behavior-service";
import { resolveAppIconPath } from "./app-icon";
import { AppearanceService } from "./appearance-service";
import { ApprovalAutomation, readApprovalAutomation } from "./approval-automation-store";
import { AttachmentPreviews } from "./attachment-previews";
import { AutomationServer } from "./automation-server";
import { backgroundServiceRegistrarFor } from "./background-service";
import { windowsStayInBackground } from "./background-windows";
import { MARION_LIFE_BILLING_TOOL } from "./billing/billing-life";
import { BillingService } from "./billing/billing-service";
import { BILLING_FILE, BillingStore } from "./billing/billing-store";
import { managedBitwardenCli } from "./bitwarden-cli-installer";
import { BitwardenConnectorService } from "./bitwarden-connector-service";
import { BitwardenConnectorStore } from "./bitwarden-connector-store";
import { BrowserDockOverlay } from "./browser-dock-overlay";
import { BrowserPictureInPicture } from "./browser-picture-in-picture";
import {
  type BrowserProfileService,
  browserProxyConnection,
  createBrowserProfileService,
} from "./browser-profile-service";
import { BrowsingMemoryPreferenceStore } from "./browsing-memory-preference-store";
import { BusyMessageModePreferenceStore } from "./busy-message-mode-preference-store";
import {
  type CacheExpiryCompactionControl,
  cacheExpiryCompactionControl,
  createCacheExpiryCompactionPreferenceStore,
} from "./cache-expiry-compaction-preference-store";
import { type ChannelFolders, createChannelFolders } from "./channel-folders";
import { ChatVisualPreviewer } from "./chat-visual-preview";
import {
  type ClaudeCompactWindowControl,
  claudeCompactWindowControl,
  createClaudeCompactWindowPreferenceStore,
} from "./claude-compact-window-preference-store";
import {
  type ClaudeUserSetupControl,
  claudeUserSetupControl,
  createClaudeUserSetupPreferenceStore,
} from "./claude-user-setup-preference-store";
import { createClaudeCloudHost } from "./cloud-session-cli";
import { CODER_FOLDERS_FILE, CoderRelay } from "./coder-relay";
import { ComputerUseDisplayAwake } from "./computer-use-display-awake";
import { ComputerUseHighlightController } from "./computer-use-highlight-window";
import { applicationBundlePath, applicationIconName } from "./computer-use-permission-app";
import { ComputerUsePermissionHelpWindowController } from "./computer-use-permission-help-window";
import {
  COMPUTER_USE_ACTION_MAX_AGE_MS,
  COMPUTER_USE_CURSOR_MAX_AGE_MS,
  chooseTarget,
  liveSession,
  pointerOnDesktop,
} from "./computer-use-target-window";
import {
  type CallComputer,
  dockChannelCommand,
  performCriticalActionElsewhere,
  sendFromDockElsewhere,
} from "./computers/actions-elsewhere";
import { giveBelongings, readBelongings } from "./computers/bot-belongings";
import { COMPUTERS_FILE, ComputersService } from "./computers/computers-service";
import { MAC_STEPS_FOLDER } from "./computers/decided-mac-steps";
import { LinkServer } from "./computers/link-server";
import { linkedFileChannel } from "./computers/linked-file";
import { MAC_STEP_ASKS_FILE, MacStepAsks } from "./computers/mac-step-asks";
import { macStepChannel } from "./computers/mac-step-channel";
import { localStation, moveChannel } from "./computers/move-channel";
import { MoveStation } from "./computers/move-station";
import { OUTBOX_FILE } from "./computers/outbox";
import { RemoteInstaller } from "./computers/remote-install";
import { SHARED_SETTINGS_FILE } from "./computers/shared-settings";
import { developmentOrigin } from "./content-security-policy";
import { createCrmPreferenceStore, crmSettingsStore } from "./crm-preference-store";
import { CuaDriverActionTap } from "./cua-driver-action-tap";
import { isSupportedCuaDriverTarget, resolveCuaDriver } from "./cua-driver-artifact";
import { CuaDriverDaemonClient } from "./cua-driver-daemon-client";
import {
  CuaDriverRuntime,
  cuaDriverCommandAlias,
  cuaDriverDrivesWayland,
  resolveCuaDriverEndpoint,
} from "./cua-driver-runtime";
import { type CustomAgentChanges, createCustomAgentChanges } from "./custom-agent-changes";
import { CUSTOM_AGENTS_FILE, CustomAgentStore } from "./custom-agent-store";
import { type CustomProviderChanges, createCustomProviderChanges } from "./custom-provider-changes";
import { CustomProviderStore } from "./custom-provider-store";
import { MCP_OAUTH_REDIRECT_URL } from "./deep-link-router";
import { DetachedBrowserWindow } from "./detached-browser-window";
import { APP_BUNDLE_ID } from "./development-profile";
import { performDynamicIslandCriticalAction } from "./dynamic-island-actions";
import { DynamicIslandFailed, DynamicIslandWindowController, toDynamicIslandFailed } from "./dynamic-island-window";
import {
  createExternalLinkPreferenceStore,
  ExternalLinkOpener,
  type ExternalLinkPreferenceStore,
} from "./external-link-opener";
import { createExternalSessions } from "./external-sessions";
import { FULL_ACCESS_PREFERENCE_FILE, FullAccessPreferenceStore } from "./full-access-preference-store";
import { type GeminiBatchKeyControl, geminiBatchKeyControl } from "./gemini-batch-key";
import {
  createGeminiReservePreferenceStore,
  type GeminiReserveControl,
  geminiReserveControl,
} from "./gemini-reserve-preference-store";
import { githubAppConfig } from "./github-connector-config";
import { GitHubConnectorService } from "./github-connector-service";
import { GitHubConnectorStore } from "./github-connector-store";
import { startReleaseBuildWatcher } from "./github-release-build";
import { createGitHubRest, type WorkflowGitHubDirectory, workflowGitHubDirectory } from "./github-rest";
import { githubSkillSource } from "./github-skill-source";
import { createGmailPreferenceStore } from "./gmail-preference-store";
import { HermesImportService } from "./hermes-import-service";
import { HermesInstaller } from "./hermes-installer";
import { HostEventsRuntime } from "./host-events-runtime";
import { agentWebhookRoutineWriter, HostEventsService, hostAgentWebhookKeys } from "./host-events-service";
import { HostTurnLimitsPreferenceStore } from "./host-turn-limits-preference-store";
import { HostUpdateCoordinator } from "./host-update-coordinator";
import { IdleRestart } from "./idle-restart";
import { InstanceTransferService } from "./instance-transfer-service";
import { InterfaceSizeService } from "./interface-size-service";
import { agentRequest, parseSendMessage } from "./ipc/agent-inputs";
import type { LearningIpcDependencies } from "./ipc/learning-handlers";
import { prepareToolRuntimeForTest } from "./ipc/mcp-server-handlers";
import { LanguageService } from "./language-service";
import { LearningPreferenceStore } from "./learning-preference-store";
import { LibraryFoldersService } from "./library-folders-service";
import { LinkAccountService } from "./link-account-service";
import { LinkAccountStore } from "./link-account-store";
import { relaunchApp } from "./linux-appimage-relaunch";
import {
  LINUX_COMPUTER_SETTINGS_FILE,
  LinuxComputerService,
  linuxComputerOwner,
  linuxComputersStore,
} from "./linux-computer-service";
import { aboveAppsWindowKind, setAboveAppsXWayland, x11OverlaysShow } from "./linux-wayland-output";
import { LocalRamGuard } from "./local-memory/local-ram-guard";
import { marionCodeOllamaModels } from "./local-memory/marion-code-models";
import { memoryPressureReader } from "./local-memory/memory-pressure";
import { ollamaModelsReader } from "./local-memory/ollama-models";
import { ollamaModelUnloader, otherOllamaClients } from "./local-memory/ollama-unload";
import { WORKLOAD_SETTINGS_FILE, WorkloadSettingsStore } from "./local-memory/workload-settings-store";
import { LocalPerson } from "./local-person";
import { localRoutineFeedDocument } from "./local-routine-calendar";
import { LocalSignInPages } from "./local-sign-in-pages";
import { localSkillLearner } from "./local-skill-learner";
import { LocalSkillLibrary } from "./local-skill-library";
import { localSkillTools } from "./local-skill-tools";
import { createLoginItem } from "./login-item";
import { LogoColorService } from "./logo-color-service";
import type { MacHapticFeedback } from "./mac-haptic-feedback";
import { restartFromInstalledCopy } from "./mac-installed-copy";
import { hidePanelFromWindowSwitchers } from "./mac-panel-activation";
import { stageSquirrelUpdate } from "./mac-update-staging";
import { MACHINE_ALERTS_PREFERENCE_FILE, MachineAlertMonitor, MachineAlertPreferenceStore } from "./machine-alerts";
import { MachineMetricsSampler, readMachineMemory } from "./machine-metrics";
import {
  computerUseCoveringWindowIds,
  computerUseDesktopPoint,
  computerUseDesktopRect,
  computerUseDisplays,
  createAgentDockWindow,
  createComputerUseHighlightWindow,
  createComputerUsePermissionHelpWindow,
  createDynamicIslandWindow,
  loadAgentDockRenderer,
  loadBrowserDockRenderer,
  loadComputerUseHighlightRenderer,
  loadComputerUsePermissionHelpRenderer,
  loadDynamicIslandRenderer,
  type MainWindowController,
  sendComputerUseHighlightPlacement,
  showMainWindow,
} from "./main-window";
import {
  coreManagedSkills,
  DATA_SKILL_SLUG,
  ManagedSkillService,
  SKILL_CREATOR_SKILL_SLUG,
} from "./managed-skill-service";
import { BuilderProviderInstances, builderSavedKeyEnvironment } from "./marion-code/builder-provider-instances";
import { BuilderThreadRuns } from "./marion-code/builder-thread-runs";
import { DESKTOP_CONTINUATIONS_FILE, DesktopSessionContinuer } from "./marion-code/desktop-session-continuer";
import { DESKTOP_OVERRIDES_FILE, DesktopSessionOverrides } from "./marion-code/desktop-session-overrides";
import { MarionCodeClient } from "./marion-code/marion-code-client";
import { removeStaleMarionCodeCookies } from "./marion-code/marion-code-cookies";
import { marionCodeDevHome } from "./marion-code/marion-code-dev-home";
import { spawnElectronMarionCodeServer } from "./marion-code/marion-code-electron-spawner";
import { rememberMarionCodeOrigin } from "./marion-code/marion-code-origin";
import {
  marionCodeProviderSwitchEnvironment,
  sendMarionCodeProviderSwitches,
  switchedOffForMarionCode,
} from "./marion-code/marion-code-provider-switches";
import {
  type MarionCodeConnection,
  MarionCodeService,
  resolveMarionCodeServerEntry,
} from "./marion-code/marion-code-service";
import { SELF_BUILD_SESSIONS_FILE, SelfBuildSessions } from "./marion-code/self-build-sessions";
import { MARION_IMPORT_LEDGER_FILE, MarionImportLedger } from "./marion-import/import-ledger";
import { mappedColor, marionLedgerKey } from "./marion-import/import-plan";
import { MARION_IMPORT_REPORT_DIRECTORY, MarionImportService } from "./marion-import/marion-import-service";
import {
  createMarionImportTargets,
  type MarionImportTargetDependencies,
  marionImportLocalIds,
} from "./marion-import/marion-import-targets";
import { marionLifeClient } from "./marion-life-client";
import { MARION_LIFE_OUTBOX_FILE, MarionLifeOutboxStore } from "./marion-life-outbox";
import { NO_HEARTBEAT_RECEIVER } from "./marion-life-records";
import {
  MARION_LIFE_KEY_FILE,
  MARION_LIFE_SETTINGS_FILE,
  MarionLifeService,
  marionLifeSettingsStore,
} from "./marion-life-service";
import { MarionStatsService } from "./marion-stats/marion-stats-service";
import {
  MCP_ACCESS_FILE,
  type McpAccessControl,
  McpAccessStore,
  mcpAgentsOnlyAdded,
  sameMcpAgents,
} from "./mcp-access-store";
import { McpOAuthProxySettingsFile } from "./mcp-oauth-proxy-store";
import { MCP_OAUTH_REDIRECT_PORT, startMcpOAuthRedirectServer } from "./mcp-oauth-redirect-server";
import { McpOAuthStore } from "./mcp-oauth-store";
import { MemoryReviewPreferenceStore } from "./memory-review-preference-store";
import { ModelDefaultsPreferenceStore } from "./model-defaults-preference-store";
import { createModelReasoningSupport, MODEL_REASONING_RETRY_WAITS_MS } from "./model-reasoning-probe";
import { ModelReleaseCatalog, ModelVisibility } from "./model-visibility";
import { NotificationPreferenceStore } from "./notification-preference-store";
import { OnePasswordConnectorService } from "./onepassword-connector-service";
import { OnePasswordConnectorStore } from "./onepassword-connector-store";
import { OwnerProfileStore } from "./owner-profile";
import { EncryptedRecordStore } from "./password-managers/encrypted-record-store";
import { PasswordManagersService } from "./password-managers/password-managers-service";
import { managedProtonPassCli } from "./password-managers/proton-pass-cli-installer";
import { ProtonPassDriver, protonPassRecordSchema } from "./password-managers/proton-pass-driver";
import { createIMessageSender } from "./phone-access/imessage-sender";
import type { PhoneAccess } from "./phone-access/phone-access";
import { createPhoneServices } from "./phone-services";
import { catalogPluginSlug, loadCatalogPluginServers } from "./plugin-catalog-servers";
import { PluginCatalogService } from "./plugin-catalog-service";
import { PointerForwardingGate } from "./pointer-forwarding-gate";
import { ProcessLauncher } from "./process-launcher";
import { PromptCacheTtlPreferenceStore } from "./prompt-cache-ttl-preference-store";
import { ProviderCredentialStore } from "./provider-credential-store";
import { createProviderDetection, type ProviderDetection } from "./provider-detection";
import { PROVIDER_DETECTION_SETTINGS_FILE, ProviderDetectionSettingsStore } from "./provider-detection-settings-store";
import {
  createProviderEnvironmentPreferenceStore,
  type ProviderEnvironmentControl,
  providerEnvironmentControl,
} from "./provider-environment-store";
import { startAccountLog, startAgentLog, startProviderLog } from "./provider-log";
import { toProviderRuntimeFailure } from "./provider-runtime-effects";
import { ProviderRuntimeManager, providerRuntimeRoot, runtimeTarget } from "./provider-runtime-manager";
import { ProviderUseSettingsStore } from "./provider-use-settings-store";
import {
  createReleaseReadyNoticeStore,
  RELEASE_READY_NOTICE_FILE,
  type ReleaseReadyNoticeStore,
} from "./release-ready-notifier";
import { RemoteChatContentPreferenceStore } from "./remote-chat-content-preference-store";
import { appendRemoteDiagnosticLog } from "./remote-diagnostics";
import { broadcastToRenderers, sendToDesktopRenderer, sendToRenderer, setRendererMirror } from "./renderer-ipc";
import { RequestedUpdate } from "./requested-update";
import { ResourceMonitor } from "./resource-monitor";
import { StatementTimings } from "./resource-summary";
import { RoutineFeedServer } from "./routine-feed-server";
import { clearRoutineHold, ROUTINE_HOLD_FILE, takeRoutineHold, writeRoutineHold } from "./routine-hold-file";
import { ScreenCapturer } from "./screen-capture";
import { safeStorageCipher } from "./secret-storage-cipher";
import { AGENT_PROCESS_VARIABLE } from "./server-memory";
import { runsAsServer } from "./server-mode";
import { ServerPersonalityPreferenceStore } from "./server-personality-preference-store";
import { SERVER_TIMEZONE_PREFERENCE_FILE, ServerTimezonePreferenceStore } from "./server-timezone-preference-store";
import {
  configureApplicationProtocol,
  configureAttachmentProtocol,
  configureServerLogoProtocols,
} from "./session-configuration";
import { readSetupState } from "./setup-store";
import { OWNER_PIN_KEY, SidebarPinStore } from "./sidebar-pin-store";
import { SkillLearningPreferenceStore } from "./skill-learning-preference-store";
import { SkillMarketplaceService } from "./skill-marketplace-service";
import { SpeechPreferenceStore } from "./speech-preference-store";
import { AGENT_CERTIFICATES_FILE, agentCertificateEnvironment } from "./system-certificates";
import { createSystemCliTracker } from "./system-cli-tracker";
import { TaskTeachService } from "./task-teach-service";
import { LEGACY_TEAM_STORE_FILE, TEAM_STORE_FILE, TeamStore } from "./team-store";
import type { TeardownRegistry } from "./teardown-registry";
import { THEME_PALETTE_DIRECTORY } from "./theme-palette-files";
import { TraceFile } from "./trace-file";
import { invokeFromOwnComputer, invokeFromPhone } from "./trusted-ipc";
import { developmentRendererUrl } from "./trusted-renderer";
import { UniversalSkillSync } from "./universal-skill-sync";
import { UniversalTeamPreferenceStore } from "./universal-team-preference-store";
import {
  macShipItDirectory,
  readNotInstalledUpdate,
  UPDATE_HANDOVER_FILE,
  UPDATE_INSTALL_RECORD_FILE,
} from "./update-install-guard";
import { readUpdatePreference, UPDATE_PREFERENCE_FILE, writeUpdatePreference } from "./update-preference-store";
import { checkRestartReadiness, type RestartReadiness } from "./update-readiness";
import {
  createDisabledUpdateAdapter,
  electronUpdaterCacheDirectory,
  isNixStoreInstall,
  loadElectronUpdater,
  supportsInstalledUpdates,
  type UpdateAdapter,
  UpdateOperationFailure,
  UpdateService,
} from "./update-service";
import { listSiblingMarionInstances } from "./update-sibling-instances";
import { VaultService } from "./vault-service";
import { VaultStore } from "./vault-store";
import { VideoReader } from "./video-reader";
import { VoiceApiKeyStore } from "./voice-api-key-store";
import { openScribeSocket } from "./voice-cloud-stream";
import {
  BARK_PLUS_MODEL_DIRECTORY,
  COHERE_TRANSCRIBE_MODEL_DIRECTORY,
  PARAKEET_MODEL_DIRECTORY,
  PARAKEET_UNIFIED_MODEL_DIRECTORY,
  removeLegacyWhisperCache,
  SUPERTONIC_MODEL_DIRECTORY,
  VoiceOperationError,
  WHISPER_TURBO_MODEL_DIRECTORY,
} from "./voice-model-service";
import { VoicePreferenceStore } from "./voice-preference-store";
import { createVoiceServerPreferenceStore, VoiceServerService } from "./voice-server-service";
import { spawnVoiceSpeechHost } from "./voice-speech-host-process";
import { VoiceSpeechService } from "./voice-speech-service";
import { spawnVoiceTranscriptionHost } from "./voice-transcription-host-process";
import { VoiceTranscriptionService } from "./voice-transcription-service";
import { macWakeScheduleReader, RoutineWakePlanner } from "./wake-schedule";
import { WebhookRelayClient } from "./webhook-relay-client";
import {
  WEBHOOK_RELAY_SETTINGS_FILE,
  WEBHOOK_RELAY_TOKEN_FILE,
  WebhookRelaySettings,
  webhookRelayPreferenceStore,
} from "./webhook-relay-settings";
import { WindowsTopmostKeeper } from "./windows-topmost-keeper";
import { createWorkflowFileExporter, type WorkflowFileExporter } from "./workflow-file-export";
import { WorkflowFoldersService } from "./workflow-folders-service";
import { sizeWorkflowPicture } from "./workflow-picture-size";

const logger = createMarionLogger("application-services");
const TEACH_REPLAY_SESSION_ID = "marion-teach";
const TEACH_REPLAY_TIMEOUT_MS = 30_000;
const SETUP_FILE = "marion-setup-v2.json";
const APPROVAL_AUTOMATION_FILE = "marion-approval-automation-v3.json";
const V2_APPROVAL_AUTOMATION_FILE = "marion-approval-automation-v2.json";
const ROUTINE_FEED_FILE = "marion-routine-feed-v1.json";
const MESSAGING_GATEWAYS_FILE = "marion-messaging-gateways-v1.json";

function developmentGatewayBases(): { telegram?: string; slack?: string; discord?: string } {
  const telegram = process.env.MARION_DEV_GATEWAY_TELEGRAM_BASE;
  const slack = process.env.MARION_DEV_GATEWAY_SLACK_BASE;
  const discord = process.env.MARION_DEV_GATEWAY_DISCORD_BASE;
  return {
    ...(telegram ? { telegram } : {}),
    ...(slack ? { slack } : {}),
    ...(discord ? { discord } : {}),
  };
}
const LEGACY_APPROVAL_AUTOMATION_FILE = "marion-approval-automation-v1.json";
const LANGUAGE_PREFERENCE_FILE = "marion-language-preference-v1.json";
const LOGO_COLOR_PREFERENCE_FILE = "marion-logo-color-preference-v1.json";
export const APPEARANCE_PREFERENCE_FILE = "marion-appearance-preference-v1.json";
const INTERFACE_SIZE_PREFERENCE_FILE = "marion-interface-size-preference-v1.json";
const NOTIFICATION_PREFERENCE_FILE = "marion-notification-preference-v1.json";
const BUSY_MESSAGE_MODE_PREFERENCE_FILE = "marion-busy-message-mode-v1.json";
const AGENT_DEFAULTS_PREFERENCE_FILE = "marion-agent-defaults-v1.json";
const MODEL_DEFAULTS_PREFERENCE_FILE = "marion-model-defaults-v1.json";
const UNIVERSAL_TEAM_PREFERENCE_FILE = "marion-universal-team-v1.json";
const AGENT_MEMORY_LIMIT_PREFERENCE_FILE = "marion-agent-memory-limit-v1.json";
const MEMORY_REVIEW_PREFERENCE_FILE = "marion-memory-review-v1.json";
const SKILL_LEARNING_PREFERENCE_FILE = "marion-skill-learning-v1.json";
const LEARNING_PREFERENCE_FILE = "marion-learning-v1.json";
const BROWSING_MEMORY_PREFERENCE_FILE = "marion-browsing-memory-v1.json";
const USER_BROWSING_FILE = "marion-browsing-steps-v1.json";
const AGENT_NOTIFICATION_LEVELS_FILE = "marion-agent-notification-levels-v1.json";
const SIDEBAR_PINS_FILE = "marion-sidebar-pins-v1.json";
const HOST_TURN_LIMITS_PREFERENCE_FILE = "marion-host-turn-limits-v1.json";
const SERVER_PERSONALITY_PREFERENCE_FILE = "marion-server-personality-v1.json";
const PROMPT_CACHE_TTL_PREFERENCE_FILE = "marion-prompt-cache-ttl-v1.json";
const CLAUDE_USER_SETUP_PREFERENCE_FILE = "marion-claude-user-setup-v1.json";
const CACHE_EXPIRY_COMPACTION_PREFERENCE_FILE = "marion-cache-expiry-compaction-v1.json";
const CRM_PREFERENCE_FILE = "marion-crm-v1.json";
const CLAUDE_COMPACT_WINDOW_PREFERENCE_FILE = "marion-claude-compact-window-v1.json";
const GEMINI_RESERVE_PREFERENCE_FILE = "marion-gemini-reserve-v1.json";
const PROVIDER_ENVIRONMENT_PREFERENCE_FILE = "marion-provider-environment-v1.json";
const MODEL_VISIBILITY_PREFERENCE_FILE = "marion-model-visibility-v1.json";
const EXTERNAL_LINK_PREFERENCE_FILE = "marion-external-link-preference-v1.json";
const APP_BEHAVIOR_PREFERENCE_FILE = "marion-app-behavior-preference-v1.json";
const DYNAMIC_ISLAND_PREFERENCE_FILE = "marion-dynamic-island-preference-v1.json";
const REMOTE_CHAT_CONTENT_PREFERENCE_FILE = "marion-remote-chat-content-v1.json";
const BROWSER_STATE_FILE = "marion-browser-state-v1.json";
const SIDEBAR_LAYOUT_FILE = "marion-sidebar-layout-v1.json";
const CUSTOM_PROVIDERS_FILE = "marion-custom-providers-v1.json";
const PROVIDER_CREDENTIAL_FILE = "marion-provider-credentials-v1.json";
const OWNER_PROFILE_FILE = "marion-owner-profile-v1.json";
const MCP_OAUTH_FILE = "marion-mcp-oauth-v1.json";
const MCP_OAUTH_PROXY_FILE = "marion-mcp-oauth-proxy-v1.json";
const GITHUB_CONNECTOR_FILE = "marion-github-connector-v1.json";
const LINK_ACCOUNT_FILE = "marion-link-account-v1.json";
const ONEPASSWORD_CONNECTOR_FILE = "marion-onepassword-connector-v1.json";
const GMAIL_PREFERENCE_FILE = "marion-gmail-v1.json";
const BILLING_KEY_FILE = "marion-billing-keys.json";
const GMAIL_CREDENTIAL_FILE = "marion-gmail-credentials.json";
const BITWARDEN_CONNECTOR_FILE = "marion-bitwarden-connector-v1.json";
const PROTONPASS_CONNECTOR_FILE = "marion-protonpass-connector-v1.json";
const VAULT_FILE = "marion-vault-v1.json";
const HERMES_IMPORT_LINKS_FILE = "marion-hermes-imports-v1.json";

const DEVELOPMENT_BUNDLE_IDENTIFIER = "com.github.Electron";

const TEARDOWN_ORDER = {
  resourceMonitor: 9,
  updater: 10,
  idleRestart: 11,
  hostUpdateCoordinator: 12,
  requestedUpdate: 13,
  hostedServerStartRetry: 14,
  launchPublishRetry: 14.5,
  hostedServerActivity: 15,
  serverMemory: 16,
  serverMode: 17,
  computerUseHighlight: 18,
  computerUsePermissionHelp: 19,
  dynamicIsland: 20,
  agentDock: 20.5,
  machineAlerts: 21,
  localMemory: 21.5,
  themePalettes: 22,
  providerAccountsHost: 27,
  providerHostSignIns: 28,
  mcpHostSignIns: 29,
  browser: 30,
  browserPictureInPicture: 40,
  detachedBrowserWindow: 40.5,
  localSignIn: 41,
  browserDock: 42,
  browserView: 45,
  providerDetection: 48,
  providerRuntimes: 50,
  localServers: 57,
  remoteServers: 60,
  voice: 70,
  speech: 71,
  remoteDesktop: 80,
  routineResults: 84,
  messaging: 85,
  webhookRelay: 85.4,
  phoneAccess: 85.5,
  computers: 85.6,
  marionCode: 85.55,
  hostEvents: 85.5,
  watchWidgetPush: 85.7,
  watchRelay: 85.75,
  signalIngress: 86,
  host: 90,
  clientBrowser: 98,
  browserEgress: 99,
  teamWebRtcBridge: 100,
  routineFlows: 103,
  workflows: 103.5,
  crm: 103.75,
  routineFeed: 104,
  mcpOAuthRedirect: 105,
  onePasswordConnector: 106,
  bitwardenConnector: 106.5,
  passwordManagers: 106.75,
  gmail: 106.8,
  githubConnector: 107,
  marionLife: 107.55,
  coderRelay: 85.54,
  linuxComputers: 107.57,
  linkAccount: 107.5,
  nearWallet: 107.6,
  automation: 108,
  storageUsage: 109,
  quotaFloor: 109.5,
  service: 110,
  processLauncher: 110.25,
  cuaDriver: 110.5,
  mcpOAuth: 111,
  centralAuth: 115,
  trace: 120,
  providerLog: 121,
  agentLog: 122,
  accountLog: 123,
  database: 130,
} as const;

export interface ApplicationServiceContext {
  marionCodePorts: readonly number[];
  windows: MainWindowController;
  appIconPath: string;
  appVariant: AppVariant;
  filesHome: string;
  systemTimezone: () => string;
  macHapticFeedback: MacHapticFeedback;
  teardown: TeardownRegistry;
  forwardOwnerProfile: (profile: OwnerProfile) => void;
  forwardBrowserDisplayState: (serverId: string, state: BrowserDisplayState) => void;
  forwardProviderRuntimeStatus: (snapshot: ProviderRuntimeSnapshot) => void;
  forwardVoiceModelStatus: (status: VoiceModelStatus) => void;
  forwardVoiceStreamTranscript: (transcript: VoiceStreamTranscript) => void;
  forwardSpeechModelStatus: (status: SpeechModelStatus) => void;
  forwardVoiceServerSettings: (settings: VoiceServerSettings | null) => void;
  forwardWorkflowNotice: (notice: WorkflowNotice) => void;
  prepareForUpdateInstall: () => Promise<void>;
  quitting: () => boolean;
  relaunchArguments: () => string[];
}

export interface ApplicationServices {
  service: AgentService;
  workflows: WorkflowsHandle;
  workflowFiles: WorkflowFileExporter;
  workflowGitHub: WorkflowGitHubDirectory;
  crm: CrmHandle;
  externalSessions: ExternalSessions;
  desktopSessionContinuer: DesktopSessionContinuer;
  desktopSessionOverrides: DesktopSessionOverrides;
  providerRuntimes: ProviderRuntimeManager;
  providerCredentials: ProviderCredentialStore;
  mcpOAuth: McpOAuth;
  localSignInPages: LocalSignInPages;
  githubConnector: GitHubConnectorService;
  marionLife: MarionLifeService;
  linuxComputers: LinuxComputerService;
  taskTeach: TaskTeachService;
  linkAccount: LinkAccountService;
  onePasswordConnector: OnePasswordConnectorService;
  bitwardenConnector: BitwardenConnectorService;
  gmail: GmailService;
  passwordManagers: PasswordManagersService;
  vault: VaultService;
  mailbox: MailboxStore;
  storageUsage: StorageUsageService;
  libraryFoldersService: LibraryFoldersService;
  workflowFoldersService: WorkflowFoldersService;
  browser: BrowserHost;
  browserPictureInPicture: BrowserPictureInPicture;
  detachedBrowserWindow: DetachedBrowserWindow;
  browserDock: BrowserDockOverlay;
  updater: UpdateService;
  describeRestartReadiness: () => RestartReadiness;
  hostUpdateCoordinator: HostUpdateCoordinator;
  requestedUpdate: RequestedUpdate;
  idleRestart: IdleRestart;
  setupFile: string;
  updatePreferenceFile: string;
  approvalAutomation: ApprovalAutomation;
  fullAccess: FullAccessPreferenceStore;
  agentAdminSettings: AgentAdminSettingsService;
  agentHostSettings: AgentHostSettingsService;
  agentDefaultsSettings: AgentDefaultsSettingsService;
  agentFolders: AgentFolders;
  channelFolders: ChannelFolders;
  agentInstructions: AgentInstructionsFiles;
  browserProfiles: BrowserProfileService;
  language: LanguageService;
  logoColor: LogoColorService;
  appearance: AppearanceService;
  interfaceSize: InterfaceSizeService;
  notificationPreference: NotificationPreferenceStore;
  releaseReadyNotice: ReleaseReadyNoticeStore;
  busyMessageMode: BusyMessageModePreferenceStore;
  agentDefaults: AgentDefaultsPreferenceStore;
  modelDefaults: ModelDefaultsPreferenceStore;
  universalTeam: UniversalTeamPreferenceStore;
  agentMemoryLimit: AgentMemoryLimitSetting;
  memoryReview: MemoryReviewPreferenceStore;
  skillLearning: SkillLearningPreferenceStore;
  browsingMemory: BrowsingMemoryPreferenceStore;
  remoteChatContent: RemoteChatContentPreferenceStore;
  agentNotificationLevels: AgentNotificationLevelStore;
  sidebarPins: SidebarPinStore;
  mcpAccess: McpAccessControl;
  serverTimezone: ServerTimezonePreferenceStore;
  hostTurnLimits: HostTurnLimitsPreferenceStore;
  serverPersonality: ServerPersonalityPreferenceStore;
  promptCacheTtl: PromptCacheTtlPreferenceStore;
  claudeUserSetup: ClaudeUserSetupControl;
  cacheExpiryCompaction: CacheExpiryCompactionControl;
  claudeCompactWindow: ClaudeCompactWindowControl;
  geminiReserve: GeminiReserveControl;
  geminiBatchKey: GeminiBatchKeyControl;
  providerEnvironment: ProviderEnvironmentControl;
  modelVisibility: ModelVisibility;
  externalLinkPreference: ExternalLinkPreferenceStore;
  externalLinks: ExternalLinkOpener;
  openLink: (url: string) => Promise<void>;
  appBehavior: AppBehaviorService;
  agentInitialization: AgentInitializationGate<AgentLifecycleFailed>;
  sidebarLayout: SidebarLayoutStore;
  person: LocalPerson;
  ownerProfile: OwnerProfileStore;
  skills: SkillMarketplaceService;
  pluginCatalog: PluginCatalogService;
  routineFeed: RoutineFeedServer;
  events: HostEventsService;
  eventsRuntime: HostEventsRuntime;
  webhookPrincipal: () => string | null;
  webhookRelay: WebhookRelayClient;
  webhookRelaySettings: WebhookRelaySettings;
  messagingGateways: MessagingGateways;
  phoneAccess: PhoneAccess;
  computers: ComputersService;
  marionCode: MarionCodeService;
  customProviders: CustomProviderStore;
  customProviderChanges: CustomProviderChanges;
  customAgentChanges: CustomAgentChanges;
  acpRegistry: AcpRegistry;
  providerDetection: ProviderDetection;
  providerDetectionSettings: ProviderDetectionSettingsStore;
  agentImport: AgentImportService;
  hermesImport: HermesImportService;
  marionImport: MarionImportService;
  billing: BillingService;
  marionStats: MarionStatsService;
  learningIpc: LearningIpcDependencies;
  instanceTransfer: InstanceTransferService;
  voice: VoiceTranscriptionService;
  speech: VoiceSpeechService;
  voiceServer: VoiceServerService;
  dynamicIsland: DynamicIslandWindowController;
  agentDock: AgentDockWindowController;
  cuaDriver: CuaDriverRuntime;
  computerUseHighlight: ComputerUseHighlightController;
  computerUsePermissionHelp: ComputerUsePermissionHelpWindowController;
  prewarmAgentDatabase: Effect.Effect<void>;
  trace: TraceFile;
  resourceMonitor: ResourceMonitor;
  machineAlerts: MachineAlertMonitor;
  localMemory: LocalRamGuard;
  workloadSettings: WorkloadSettingsStore;
  teamStore: TeamStore;
}

function computerUseCapability(state: ComputerUseState): CapabilityState {
  if (state.status === "ready") return "ready";
  if (state.status === "permissions-required" || state.status === "restart-required") return "setup-required";
  return "unavailable";
}

export async function createApplicationServices({
  windows,
  marionCodePorts,
  appIconPath,
  appVariant,
  filesHome,
  systemTimezone,
  macHapticFeedback,
  teardown,
  forwardOwnerProfile,
  forwardBrowserDisplayState,
  forwardProviderRuntimeStatus,
  forwardVoiceModelStatus,
  forwardVoiceStreamTranscript,
  forwardSpeechModelStatus,
  forwardVoiceServerSettings,
  forwardWorkflowNotice,
  prepareForUpdateInstall,
  quitting,
  relaunchArguments,
}: ApplicationServiceContext): Promise<ApplicationServices> {
  performance.mark("marion:services.start");
  teardown.push(
    TEARDOWN_ORDER.providerLog,
    "the provider log",
    startProviderLog(join(app.getPath("userData"), "logs")),
  );
  teardown.push(TEARDOWN_ORDER.agentLog, "the agent log", startAgentLog(join(app.getPath("userData"), "logs")));
  teardown.push(TEARDOWN_ORDER.accountLog, "the account log", startAccountLog(join(app.getPath("userData"), "logs")));
  const externalLinkPreference = createExternalLinkPreferenceStore(
    join(app.getPath("userData"), EXTERNAL_LINK_PREFERENCE_FILE),
  );
  const externalLinks = new ExternalLinkOpener({
    preference: externalLinkPreference,
    platform: process.platform,
    openDefault: (url) => shell.openExternal(url),
    onFallback: (fallback) =>
      sendToRenderer(
        BrowserWindow.getFocusedWindow() ?? windows.getMainWindow(),
        IPC_ENDPOINTS.app.externalLinkFallback,
        fallback,
      ),
  });
  let openOnMac: ((url: string) => void) | null = null;
  const openLink = async (url: string) => {
    if (runsAsServer()) openOnMac?.(url);
    else if (windowsStayInBackground()) await shell.openExternal(url);
    else await runCauseEffect(externalLinks.open(url));
  };
  let criticalActionTargets: { agents: AgentService; person: LocalPerson; elsewhere: CallComputer } | null = null;
  const windowKind = aboveAppsWindowKind(false);
  const language = new LanguageService({
    path: join(app.getPath("userData"), LANGUAGE_PREFERENCE_FILE),
    systemLocale: app.getLocale(),
  });
  const pointerForwarding =
    windowKind === "tool" ? new PointerForwardingGate(() => screen.getCursorScreenPoint()) : null;
  const topmost = windowKind === "tool" ? new WindowsTopmostKeeper() : null;
  const dynamicIsland = new DynamicIslandWindowController({
    windowKind,
    preferencePath: join(app.getPath("userData"), DYNAMIC_ISLAND_PREFERENCE_FILE),
    ...(developmentRendererUrl()
      ? { defaultPreference: { ...DEFAULT_DYNAMIC_ISLAND_PREFERENCE, enabled: false } }
      : {}),
    createWindow: createDynamicIslandWindow,
    loadWindow: (window, display) => loadDynamicIslandRenderer(window, display, appVariant),
    getDisplays: () => screen.getAllDisplays(),
    getPrimaryDisplay: () => screen.getPrimaryDisplay(),
    getMainWindow: windows.getMainWindow,
    getFocusedWindow: () => BrowserWindow.getFocusedWindow(),
    ensureMainWindow: windows.ensureMainWindow,
    presentMainWindow: showMainWindow,
    performHaptic: () => macHapticFeedback.performAlignment(),
    showContextMenu: (window) =>
      Menu.buildFromTemplate([
        {
          label: language.translate("menu.hideDynamicIsland"),
          click: () =>
            void runCauseEffect(
              dynamicIsland
                .hide()
                .pipe(
                  Effect.andThen(
                    setAboveAppsXWayland(app.getPath("userData"), "dynamic-island", false).pipe(Effect.ignore),
                  ),
                ),
            ).catch((error: unknown) => logger.warn("The Dynamic Island did not turn off.", toLogValue(error))),
        },
      ]).popup({ window }),
    pointerForwarding,
    topmost,
    performCriticalAction: (action) =>
      Effect.suspend(() => {
        if (!criticalActionTargets) {
          return Effect.fail(new DynamicIslandFailed({ cause: new Error(sourceText("error.app.notReady")) }));
        }
        const { agents, person, elsewhere } = criticalActionTargets;
        if (action.serverId !== LOCAL_SERVER_ID)
          return Effect.tryPromise({
            try: () => performCriticalActionElsewhere(elsewhere, action),
            catch: (cause) => new DynamicIslandFailed({ cause }),
          });
        return performDynamicIslandCriticalAction(action, agents, () => person.conversationSender()).pipe(
          toDynamicIslandFailed,
        );
      }),
  });
  teardown.push(TEARDOWN_ORDER.dynamicIsland, "the Dynamic Island", () => dynamicIsland.destroy());
  const agentDock = new AgentDockWindowController({
    windowKind,
    createWindow: createAgentDockWindow,
    loadWindow: loadAgentDockRenderer,
    screen,
    getMainWindow: windows.getMainWindow,
    ensureMainWindow: windows.ensureMainWindow,
    presentMainWindow: showMainWindow,
    pointerForwarding,
    topmost,
    sendMessage: (action) =>
      Effect.suspend(() => {
        if (!criticalActionTargets) {
          return Effect.fail(new AgentDockFailed({ cause: new Error(sourceText("error.app.notReady")) }));
        }
        const { agents, person, elsewhere } = criticalActionTargets;
        const openStarted = (threadId: string | null) =>
          threadId === null || action.type !== "start-thread"
            ? Effect.void
            : agentDock.performAction(0, {
                type: "open-thread",
                serverId: action.serverId,
                agentId: action.agentId,
                threadId,
                started: true,
              });
        if (action.serverId !== LOCAL_SERVER_ID)
          return Effect.tryPromise({
            try: () => sendFromDockElsewhere(elsewhere, action),
            catch: (cause) => new AgentDockFailed({ cause }),
          }).pipe(Effect.flatMap(openStarted));
        if (action.type === "start-thread") {
          const input = { agentId: action.agentId, text: action.text, clientMessageId: action.clientMessageId };
          const started = agents.startTask(input, person.conversationSender()).pipe(toAgentDockFailed);
          return started.pipe(Effect.flatMap((task) => openStarted(task.id)));
        }
        if (action.seat.kind === "channel") {
          const command = dockChannelCommand(action.seat.id, action.text, action.clientMessageId);
          const sent = agents.channels.command(command, person.channelActor()).pipe(Effect.asVoid);
          return sent.pipe(toAgentDockFailed);
        }
        if (action.taskId !== undefined) {
          const input = {
            agentId: action.seat.id,
            taskId: action.taskId,
            text: action.text,
            clientMessageId: action.clientMessageId,
          };
          const sent = agents.sendMessage(input, person.conversationSender()).pipe(Effect.asVoid);
          return sent.pipe(toAgentDockFailed);
        }
        return performDynamicIslandCriticalAction(
          {
            type: "send-message",
            serverId: action.serverId,
            agentId: action.seat.id,
            text: action.text,
            clientMessageId: action.clientMessageId,
          },
          agents,
          () => person.conversationSender(),
        ).pipe(toAgentDockFailed);
      }),
  });
  teardown.push(TEARDOWN_ORDER.agentDock, "the agent dock", () => agentDock.destroy());
  const ownerProfile = new OwnerProfileStore(join(app.getPath("userData"), OWNER_PROFILE_FILE));
  await runCauseEffect(ownerProfile.load());
  ownerProfile.on("changed", forwardOwnerProfile);
  const agentDefaults = createAgentDefaultsPreferenceStore(
    join(app.getPath("userData"), AGENT_DEFAULTS_PREFERENCE_FILE),
  );
  await runCauseEffect(agentDefaults.load());
  const modelDefaults = new ModelDefaultsPreferenceStore(join(app.getPath("userData"), MODEL_DEFAULTS_PREFERENCE_FILE));
  await runCauseEffect(modelDefaults.load());
  const universalTeam = new UniversalTeamPreferenceStore(join(app.getPath("userData"), UNIVERSAL_TEAM_PREFERENCE_FILE));
  await runCauseEffect(universalTeam.load());
  const learningPreference = new LearningPreferenceStore(join(app.getPath("userData"), LEARNING_PREFERENCE_FILE));
  await runCauseEffect(learningPreference.load());
  const learningChanged = () => {
    broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.learning.changed);
  };
  const store = new AgentStore(
    app.getPath("userData"),
    filesHome,
    new MarionDatabase(app.getPath("userData"), checkDatabaseIntegrityInHost),
    () => agentDefaults.get(),
  );
  performance.mark("marion:services.pre-store");
  await runCauseEffect(store.initialize());
  performance.mark("marion:services.store");
  teardown.push(TEARDOWN_ORDER.database, "the database", () => store.database.close(), { afterAbandonedSteps: true });
  const skillCreator = new ManagedSkillService(
    app.isPackaged
      ? join(process.resourcesPath, "managed-skills", "marion-skill-creator", "SKILL.md")
      : resolve(__dirname, "../../resources/managed-skills/marion-skill-creator/SKILL.md"),
    undefined,
    undefined,
    SKILL_CREATOR_SKILL_SLUG,
  );
  const dataSkill = new ManagedSkillService(
    app.isPackaged
      ? join(process.resourcesPath, "managed-skills", "marion-data", "SKILL.md")
      : resolve(__dirname, "../../resources/managed-skills/marion-data/SKILL.md"),
    undefined,
    undefined,
    DATA_SKILL_SLUG,
  );
  const coreSkills = coreManagedSkills(app.isPackaged ? process.resourcesPath : resolve(__dirname, "../../resources"));
  await Effect.runPromise(
    Effect.all(
      [skillCreator, dataSkill, ...coreSkills].map((skill) => skill.syncAll(store.list())),
      {
        concurrency: "unbounded",
        discard: true,
      },
    ),
  );
  performance.mark("marion:services.skills");
  const sidebarLayout = new SidebarLayoutStore(join(app.getPath("userData"), SIDEBAR_LAYOUT_FILE));
  await runCauseEffect(sidebarLayout.initialize());
  const libraryFolders = new LibraryFoldersStore(join(app.getPath("userData"), LIBRARY_FOLDERS_FILE));
  await runCauseEffect(libraryFolders.initialize());
  const workflowFolders = new WorkflowFoldersStore(join(app.getPath("userData"), WORKFLOW_FOLDERS_FILE));
  await runCauseEffect(workflowFolders.initialize());
  const mailbox = new MailboxStore(app.getPath("userData"), store.sharedRoot, store.database);
  await runCauseEffect(mailbox.initialize());
  configureApplicationProtocol();
  const developmentUrl = developmentRendererUrl();
  const certificateEnvironment = await Effect.runPromise(
    agentCertificateEnvironment(join(app.getPath("userData"), AGENT_CERTIFICATES_FILE)).pipe(
      Effect.catch((error) =>
        Effect.sync(() => {
          logger.warn("Could not give the system root certificates to agent processes:", toLogValue(error));
          return {};
        }),
      ),
    ),
  );
  const serverEnvironment = {
    [AGENT_PROCESS_VARIABLE]: "1",
    ...certificateEnvironment,
  };
  const browserProfileStore = new BrowserProfileStore(store.database);
  const browserProxyStore = new BrowserProxyStore(store.database);
  const siteMemoryStore = new AgentMemoryStore(store.database);
  const browserProxyCipher = safeStorageCipher("error.app.secretStorageUnavailable");
  const browsingMemory = new BrowsingMemoryPreferenceStore(
    join(app.getPath("userData"), BROWSING_MEMORY_PREFERENCE_FILE),
  );
  await runCauseEffect(browsingMemory.load());
  const remoteChatContent = new RemoteChatContentPreferenceStore(
    join(app.getPath("userData"), REMOTE_CHAT_CONTENT_PREFERENCE_FILE),
  );
  await runCauseEffect(remoteChatContent.load());
  const userBrowsing = new UserBrowsingLog(join(app.getPath("userData"), USER_BROWSING_FILE));
  await Effect.runPromise(userBrowsing.load());
  browsingMemory.onChange(({ enabled }) => {
    if (!enabled) Effect.runFork(userBrowsing.clear());
  });
  let browserProxyStatusChanged = () => {};
  let agentBrowserProfiles: BrowserProfileService | null = null;
  let crmHandle: CrmHandle | null = null;
  let billingToolHost: BillingToolHost | null = null;
  const agentThreads = new AgentThreadStore(store.database);
  const agentMemoryOn = (agentId: string) => {
    const agent = store.get(agentId);
    return agent === undefined || agentMemoryEnabled(agent);
  };
  const teachRecorder = new TaskTeachRecorder();
  let taskTeach: TaskTeachService | null = null;
  const quitShortcutOfMainWindow = (input: Input) => {
    const window = windows.getMainWindow();
    return window !== null && windows.handleQuitShortcut(window, input);
  };
  const browser = new BrowserHost(
    windows.hostWindow,
    store.downloadsRoot,
    join(app.getPath("userData"), BROWSER_STATE_FILE),
    {
      teachRecorder,
      memoryLow: () => false,
      memoryCritical: () => false,
      browserProfile: (agentId) => {
        const agent = store.get(agentId);
        return agent ? agentBrowserProfile(agent) : { kind: "shared" };
      },
      profileExists: (profileId) => browserProfileStore.get(profileId) !== undefined,
      agentChat: (threadId) => browserAgentChat(store, agentThreads, threadId),
      profileProxy: (profileId) => browserProxyConnection(browserProxyStore, browserProxyCipher, profileId),
      onProxyStatusChanged: () => browserProxyStatusChanged(),
      quitShortcut: quitShortcutOfMainWindow,
      pagePreload: join(__dirname, "../preload/browserPage.cjs"),
      siteMemories: (agentId, hostname) =>
        agentMemoryOn(agentId)
          ? siteMemoryStore
              .forHost(agentId, hostname)
              .flatMap(({ id, site, text }) => (site ? [{ id, site, text: redactSecrets(text) }] : []))
          : [],
      userBrowsing: {
        enabled: () => browsingMemory.get().enabled,
        record: (agentId, step) => {
          if (agentMemoryOn(agentId)) Effect.runFork(userBrowsing.record(agentId, step));
        },
      },
      hideFromWindowSwitchers: hidePanelFromWindowSwitchers,
    },
  );
  teardown.push(TEARDOWN_ORDER.browser, "the browser", () => runCauseEffect(browser.destroy()));
  await runCauseEffect(browser.restore(store.list().map((agent) => ({ id: agent.id, threadId: agent.threadId }))));
  performance.mark("marion:services.browser");
  const browserPictureInPicture = new BrowserPictureInPicture({
    mainWindow: windows.getMainWindow,
    browser,
    preloadPath: join(__dirname, "../preload/index.cjs"),
    iconPath: appIconPath,
    ...(developmentUrl === undefined ? {} : { developmentUrl }),
    onEvent: (event) => {
      const window = windows.getMainWindow();
      if (!window || window.isDestroyed()) return;
      sendToRenderer(window, IPC_ENDPOINTS.browser.pictureInPictureEvent, event);
    },
  });
  teardown.push(TEARDOWN_ORDER.browserPictureInPicture, "picture in picture", () => browserPictureInPicture.destroy());
  const detachedBrowserWindow = new DetachedBrowserWindow({
    mainWindow: windows.getMainWindow,
    browser,
    preloadPath: join(__dirname, "../preload/index.cjs"),
    iconPath: appIconPath,
    title: () => language.translate("browser.panel.label"),
    ...(developmentUrl === undefined ? {} : { developmentUrl }),
    onEvent: (event) => {
      const window = windows.getMainWindow();
      if (!window || window.isDestroyed()) return;
      sendToRenderer(window, IPC_ENDPOINTS.browser.windowEvent, event);
    },
    onModel: (window, model) => {
      sendToRenderer(window, IPC_ENDPOINTS.browser.windowModel, model);
    },
  });
  teardown.push(TEARDOWN_ORDER.detachedBrowserWindow, "the browser window", () => detachedBrowserWindow.destroy());
  const browserDock = new BrowserDockOverlay({
    mainWindow: windows.getMainWindow,
    preloadPath: join(__dirname, "../preload/index.cjs"),
    load: loadBrowserDockRenderer,
    forwardShortcut: (input) => quitShortcutOfMainWindow(input) || browser.forwardDockShortcut(input),
  });
  browser.setMainPageListener((page) => browserDock.setPage(page));
  teardown.push(TEARDOWN_ORDER.browserDock, "the browser dock", () => {
    browser.setMainPageListener(null);
    browserDock.destroy();
  });
  browser.onChanged((tabs, activeTabId) => forwardBrowserDisplayState(LOCAL_SERVER_ID, { tabs, activeTabId }));
  const setupFile = join(app.getPath("userData"), SETUP_FILE);
  const updatePreferenceFile = join(app.getPath("userData"), UPDATE_PREFERENCE_FILE);
  const routineHoldFile = join(app.getPath("userData"), ROUTINE_HOLD_FILE);
  const logoColor = new LogoColorService({ path: join(app.getPath("userData"), LOGO_COLOR_PREFERENCE_FILE) });
  const appearance = new AppearanceService({
    path: join(app.getPath("userData"), APPEARANCE_PREFERENCE_FILE),
    paletteDirectory: join(app.getPath("userData"), THEME_PALETTE_DIRECTORY),
    supportsTransparentWindow: process.platform === "darwin",
  });
  const interfaceSize = new InterfaceSizeService({
    path: join(app.getPath("userData"), INTERFACE_SIZE_PREFERENCE_FILE),
  });
  const notificationPreference = new NotificationPreferenceStore(
    join(app.getPath("userData"), NOTIFICATION_PREFERENCE_FILE),
  );
  const releaseReadyNotice = createReleaseReadyNoticeStore(join(app.getPath("userData"), RELEASE_READY_NOTICE_FILE));
  const busyMessageMode = new BusyMessageModePreferenceStore(
    join(app.getPath("userData"), BUSY_MESSAGE_MODE_PREFERENCE_FILE),
  );
  const agentMemoryLimit = new AgentMemoryLimitPreferenceStore(
    join(app.getPath("userData"), AGENT_MEMORY_LIMIT_PREFERENCE_FILE),
  );
  const memoryReview = new MemoryReviewPreferenceStore(join(app.getPath("userData"), MEMORY_REVIEW_PREFERENCE_FILE));
  const agentNotificationLevels = new AgentNotificationLevelStore(
    join(app.getPath("userData"), AGENT_NOTIFICATION_LEVELS_FILE),
  );
  const sidebarPins = new SidebarPinStore(join(app.getPath("userData"), SIDEBAR_PINS_FILE));
  const skillLearning = new SkillLearningPreferenceStore(join(app.getPath("userData"), SKILL_LEARNING_PREFERENCE_FILE));
  const mcpAccessStore = new McpAccessStore(join(app.getPath("userData"), MCP_ACCESS_FILE));
  const serverTimezone = new ServerTimezonePreferenceStore(
    join(app.getPath("userData"), SERVER_TIMEZONE_PREFERENCE_FILE),
    systemTimezone,
  );
  const hostTurnLimits = new HostTurnLimitsPreferenceStore(
    join(app.getPath("userData"), HOST_TURN_LIMITS_PREFERENCE_FILE),
    () => null,
  );
  const workloadSettings = new WorkloadSettingsStore(join(app.getPath("userData"), WORKLOAD_SETTINGS_FILE));
  const serverPersonality = new ServerPersonalityPreferenceStore(
    join(app.getPath("userData"), SERVER_PERSONALITY_PREFERENCE_FILE),
  );
  const promptCacheTtl = new PromptCacheTtlPreferenceStore(
    join(app.getPath("userData"), PROMPT_CACHE_TTL_PREFERENCE_FILE),
  );
  const claudeUserSetup = createClaudeUserSetupPreferenceStore(
    join(app.getPath("userData"), CLAUDE_USER_SETUP_PREFERENCE_FILE),
  );
  const cacheExpiryCompaction = createCacheExpiryCompactionPreferenceStore(
    join(app.getPath("userData"), CACHE_EXPIRY_COMPACTION_PREFERENCE_FILE),
  );
  const crmPreference = createCrmPreferenceStore(join(app.getPath("userData"), CRM_PREFERENCE_FILE));
  const claudeCompactWindow = createClaudeCompactWindowPreferenceStore(
    join(app.getPath("userData"), CLAUDE_COMPACT_WINDOW_PREFERENCE_FILE),
  );
  const geminiReserve = createGeminiReservePreferenceStore(
    join(app.getPath("userData"), GEMINI_RESERVE_PREFERENCE_FILE),
  );
  const providerEnvironment = createProviderEnvironmentPreferenceStore(
    join(app.getPath("userData"), PROVIDER_ENVIRONMENT_PREFERENCE_FILE),
  );
  const appBehavior = new AppBehaviorService({
    path: join(app.getPath("userData"), APP_BEHAVIOR_PREFERENCE_FILE),
    loginItem: createLoginItem({
      appVariant,
      server: runsAsServer(),
    }),
    offersBackground: true,
    menuBar: process.platform === "darwin",
    offersKeepAwake: process.platform !== "linux",
    offersQuitGuard: process.platform === "darwin",
    routineWakeStatus: process.platform === "darwin" ? () => routineWakePlanner.status() : null,
    backgroundService: backgroundServiceRegistrarFor({
      platform: process.platform,
      isPackaged: app.isPackaged,
      environment: process.env,
      api: app,
    }),
  });
  const routineWakePlanner = new RoutineWakePlanner({
    reader: macWakeScheduleReader(),
    nextNightRun: () => service.nextNightRoutineRun(new Date()),
    onBattery: () => powerMonitor.isOnBatteryPower(),
  });
  const loadPreferences = Effect.all(
    [
      language.load(),
      logoColor.load(),
      interfaceSize.load(),
      notificationPreference.load(),
      releaseReadyNotice.load(),
      busyMessageMode.load(),
      agentMemoryLimit.load(),
      agentNotificationLevels.load(),
      sidebarPins.load(),
      memoryReview.load(),
      skillLearning.load(),
      serverTimezone.load(),
      hostTurnLimits.load(),
      workloadSettings.load(),
      serverPersonality.load(),
      promptCacheTtl.load(),
      claudeUserSetup.load(),
      cacheExpiryCompaction.load(),
      crmPreference.load(),
      claudeCompactWindow.load(),
      geminiReserve.load(),
      providerEnvironment.load(),
      externalLinkPreference.load(),
      appBehavior.load(),
    ],
    { concurrency: "unbounded", discard: true },
  );
  const [setupState, palettesWatch, mcpAccessLoaded] = await Promise.all([
    runCauseEffect(readSetupState(setupFile)),
    runCauseEffect(appearance.load()).then(() => Effect.runPromise(appearance.followPalettes())),
    runCauseEffect(mcpAccessStore.load()),
    runCauseEffect(loadPreferences),
  ]);
  teardown.push(TEARDOWN_ORDER.themePalettes, "the theme palette watch", palettesWatch);
  if (!mcpAccessLoaded)
    logger.warn(
      "The MCP access file did not load. No agent or member gets an MCP server until an admin saves its access.",
    );
  void Effect.runPromise(appBehavior.refreshLoginItem()).catch((error) =>
    logger.warn("The login item did not refresh.", toLogValue(error)),
  );
  void Effect.runPromise(appBehavior.refreshBackgroundService()).catch((error) =>
    logger.warn("The background service did not refresh.", toLogValue(error)),
  );
  const updatePreference = await runCauseEffect(readUpdatePreference(updatePreferenceFile));
  const fullAccess = new FullAccessPreferenceStore(join(app.getPath("userData"), FULL_ACCESS_PREFERENCE_FILE));
  await runCauseEffect(fullAccess.load());
  const approvalAutomationFile = join(app.getPath("userData"), APPROVAL_AUTOMATION_FILE);
  const approvalAutomation = new ApprovalAutomation({
    path: approvalAutomationFile,
    initial: await runCauseEffect(
      readApprovalAutomation(
        approvalAutomationFile,
        store.list().map((agent) => agent.id),
        [V2_APPROVAL_AUTOMATION_FILE, LEGACY_APPROVAL_AUTOMATION_FILE].map((file) =>
          join(app.getPath("userData"), file),
        ),
      ),
    ),
    knownAgentIds: () => store.list().map((agent) => agent.id),
    fullAccess: () => fullAccess.enabled(),
  });
  const providerUse = new ProviderUseSettingsStore(join(app.getPath("userData"), "marion-provider-use-v1.json"));
  const providerAccounts = new ProviderAccountStore(
    join(app.getPath("userData"), "marion-provider-accounts-v1.json"),
    join(app.getPath("userData"), "provider-accounts"),
  );
  await Promise.all([runCauseEffect(providerUse.load()), runCauseEffect(providerAccounts.load())]);
  const providerRuntimesRoot = providerRuntimeRoot({
    appData: app.getPath("appData"),
    userDataOverride: app.commandLine.getSwitchValue("user-data-dir"),
    developmentStore: app.isPackaged ? undefined : process.env.MARION_DEV_PROVIDER_RUNTIMES,
  });
  const providerDownloads = join(app.getPath("userData"), "provider-runtimes", ".downloads");
  const hermesInstaller = new HermesInstaller({
    downloadRoot: providerDownloads,
    refreshProvider: () => service.refreshProvider("hermes"),
  });
  const providerRuntimes = new ProviderRuntimeManager({
    isProviderOn: (provider) => !providerUse.off().includes(provider),
    autoUpdateProviders: updatePreference.autoUpdateProviders,
    root: providerRuntimesRoot,
    downloadRoot: providerDownloads,
    hermesInstaller,
    updateRuntime: (runtime, install, signal, onWait) => {
      if (isManagedToolRuntime(runtime)) return install().pipe(Effect.asVoid);
      return service
        .updateProviderCli(
          runtime,
          () =>
            install().pipe(
              Effect.mapError(
                (error) => new AgentLifecycleFailed({ operation: "updateProviderCli.install", cause: error.cause }),
              ),
            ),
          signal,
          onWait,
        )
        .pipe(Effect.asVoid, toProviderRuntimeFailure);
    },
  });
  let updateCheckWait: Fiber.Fiber<void> | null = null;
  let modelReasoningWait: Fiber.Fiber<void> | null = null;
  teardown.push(TEARDOWN_ORDER.providerRuntimes, "the provider runtimes", () =>
    runCauseEffect(
      Effect.gen(function* () {
        if (updateCheckWait) yield* Fiber.interrupt(updateCheckWait);
        if (modelReasoningWait) yield* Fiber.interrupt(modelReasoningWait);
        yield* providerRuntimes.stop();
      }),
    ),
  );
  const secretCipher = safeStorageCipher("error.app.secretStorageUnavailable");
  const customProviders = new CustomProviderStore({
    path: join(app.getPath("userData"), CUSTOM_PROVIDERS_FILE),
    cipher: secretCipher,
  });
  const modelReasoning = createModelReasoningSupport(() => customProviders.configs());
  const customAgents = new CustomAgentStore({
    path: join(app.getPath("userData"), CUSTOM_AGENTS_FILE),
    cipher: secretCipher,
  });
  await Promise.all([
    runCauseEffect(providerRuntimes.initialize()),
    runCauseEffect(customProviders.load()),
    runCauseEffect(customAgents.load()),
  ]);
  const providerDetectionSettings = new ProviderDetectionSettingsStore(
    join(app.getPath("userData"), PROVIDER_DETECTION_SETTINGS_FILE),
  );
  performance.mark("marion:services.preferences");
  await runCauseEffect(providerDetectionSettings.load());
  const modelReleaseCatalog = new ModelReleaseCatalog();
  const providerDetection = await Effect.runPromise(
    createProviderDetection({
      settings: providerDetectionSettings,
      customProviders,
      customAgents,
      catalog: modelReleaseCatalog,
    }),
  );
  teardown.push(TEARDOWN_ORDER.providerDetection, "model server discovery", () =>
    Effect.runPromise(providerDetection.close()),
  );
  const providerCredentials = new ProviderCredentialStore(
    join(app.getPath("userData"), PROVIDER_CREDENTIAL_FILE),
    secretCipher,
  );
  performance.mark("marion:services.provider-detection");
  const credentialLoadError = await Effect.runPromise(providerCredentials.load());
  if (credentialLoadError) {
    logger.warn(
      `Marion Agent could not read the provider key file (${credentialLoadError.name}). It was left unchanged.`,
    );
  }
  const providerEnvironmentSetting = providerEnvironmentControl(providerEnvironment, providerCredentials, (provider) =>
    service.providerSpawnSettingsChanged(provider).pipe(
      Effect.catch((failure) =>
        Effect.sync(() =>
          logger.warn(`${provider} did not restart after its variables changed.`, toLogValue(failure.cause)),
        ),
      ),
      Effect.tap(() => Effect.sync(() => service.notifyProviderSettingsChanged())),
      Effect.asVoid,
    ),
  );
  const mcpOAuthStore = new McpOAuthStore(join(app.getPath("userData"), MCP_OAUTH_FILE), secretCipher);
  const mcpOAuthLoadError = await Effect.runPromise(mcpOAuthStore.load());
  if (mcpOAuthLoadError) {
    logger.warn(`Marion Agent could not read the MCP sign-in file (${mcpOAuthLoadError.name}). It was left unchanged.`);
  }
  const mcpOAuthProxySettings = new McpOAuthProxySettingsFile(
    join(app.getPath("userData"), MCP_OAUTH_PROXY_FILE),
    secretCipher,
  );
  const mcpOAuthProxyLoadError = await Effect.runPromise(mcpOAuthProxySettings.load());
  if (mcpOAuthProxyLoadError) {
    logger.warn(
      `Marion Agent could not read the MCP sign-in proxy file (${mcpOAuthProxyLoadError.name}). A new port is used.`,
    );
  }
  let mcpOAuthAuthority: McpOAuth | null = null;
  const mcpOAuthDeepLink = () =>
    (process.platform === "linux" || app.isPackaged) && app.isDefaultProtocolClient("marion")
      ? MCP_OAUTH_REDIRECT_URL
      : undefined;
  performance.mark("marion:services.mcp-sign-in-file");
  const mcpOAuthRedirect = await startMcpOAuthRedirectServer({
    language,
    preferredPort: MCP_OAUTH_REDIRECT_PORT,
    deliver: (state, code) => {
      const elsewhere = mcpOAuthAuthority?.openedElsewhere(state) ?? false;
      const exchange = elsewhere ? null : (mcpOAuthAuthority?.grantExchange(state) ?? null);
      if (!mcpOAuthAuthority?.receiveAuthorizationCode(state, code)) return false;
      if (elsewhere) return true;
      const current = windows.getMainWindow();
      if (current && !current.isDestroyed()) showMainWindow(current);
      return exchange ? Effect.runPromise(exchange) : true;
    },
  }).catch((error: unknown) => {
    logger.warn(
      "Marion Agent could not listen for MCP sign-ins on this machine, so the marion-agent:// link is used instead. Servers that refuse it cannot be signed in to:",
      toLogValue(error),
    );
    return null;
  });
  if (mcpOAuthRedirect) {
    teardown.push(TEARDOWN_ORDER.mcpOAuthRedirect, "the MCP sign-in listener", () => mcpOAuthRedirect.close());
  }
  const mcpOAuth = new McpOAuth({
    storage: mcpOAuthStore,
    openExternal: openLink,
    redirectUrl: mcpOAuthRedirect?.redirectUrl ?? MCP_OAUTH_REDIRECT_URL,
    deepLinkRedirectUrl: mcpOAuthDeepLink,
    logger: createMarionLogger("mcp-oauth"),
  });
  mcpOAuthAuthority = mcpOAuth;
  teardown.push(TEARDOWN_ORDER.mcpOAuth, "MCP token refresh", () => Effect.runPromise(mcpOAuth.close()));
  const githubConnector = new GitHubConnectorService({
    app: githubAppConfig(),
    store: new GitHubConnectorStore(join(app.getPath("userData"), GITHUB_CONNECTOR_FILE), secretCipher),
    toolDirectory: join(app.getPath("userData"), "provider-state", "github"),
    apiUrl: null,
    openExternal: openLink,
  });
  await runCauseEffect(githubConnector.load());
  teardown.push(TEARDOWN_ORDER.githubConnector, "the GitHub connection", () =>
    runCauseEffect(githubConnector.dispose()),
  );
  const linkAccount = new LinkAccountService({
    store: new LinkAccountStore(join(app.getPath("userData"), LINK_ACCOUNT_FILE), secretCipher),
    openExternal: openLink,
  });
  await Effect.runPromise(linkAccount.load());
  teardown.push(TEARDOWN_ORDER.linkAccount, "the Link account", () => Effect.runPromise(linkAccount.dispose()));
  const bitwardenCliTarget = runtimeTarget(process.platform, process.arch);
  const bitwardenDataDirectory = join(app.getPath("userData"), "provider-state", "bitwarden-host");
  const bitwardenConnector = new BitwardenConnectorService({
    host: {
      store: new BitwardenConnectorStore(join(app.getPath("userData"), BITWARDEN_CONNECTOR_FILE), secretCipher),
      dataDirectory: bitwardenDataDirectory,
      installCli: bitwardenCliTarget
        ? (signal) =>
            managedBitwardenCli({
              directory: join(app.getPath("userData"), "provider-state", "bitwarden-cli"),
              dataDirectory: bitwardenDataDirectory,
              target: bitwardenCliTarget,
              signal,
            })
        : null,
    },
  });
  await runCauseEffect(bitwardenConnector.load());
  teardown.push(TEARDOWN_ORDER.bitwardenConnector, "the Bitwarden connection", async () => {
    await runCauseEffect(bitwardenConnector.dispose());
  });

  const vault = new VaultService({
    store: new VaultStore(join(app.getPath("userData"), VAULT_FILE), secretCipher),
    canPersist: secretCipher.canPersist,
  });
  await Effect.runPromise(vault.load());

  const onePasswordCliTarget = runtimeTarget(process.platform, process.arch);
  const onePasswordConnector = new OnePasswordConnectorService({
    store: new OnePasswordConnectorStore(join(app.getPath("userData"), ONEPASSWORD_CONNECTOR_FILE), secretCipher),
    hostName: hostname(),
    appVersion: app.getVersion(),
    cliInstall: onePasswordCliTarget
      ? { directory: join(app.getPath("userData"), "provider-state", "1password-cli"), target: onePasswordCliTarget }
      : null,
    openExternal: openLink,
  });
  await runCauseEffect(onePasswordConnector.load());
  performance.mark("marion:services.connectors");
  teardown.push(TEARDOWN_ORDER.onePasswordConnector, "the 1Password connection", () =>
    runCauseEffect(onePasswordConnector.dispose()),
  );
  const protonPassCliTarget = runtimeTarget(process.platform, process.arch);
  const passwordManagers = new PasswordManagersService([
    new ProtonPassDriver({
      store: new EncryptedRecordStore({
        path: join(app.getPath("userData"), PROTONPASS_CONNECTOR_FILE),
        cipher: secretCipher,
        decode: Schema.decodeUnknownSync(protonPassRecordSchema),
        unreadable: sourceText("error.connector.protonPassFileUnreadable"),
      }),
      dataDirectory: join(app.getPath("userData"), "provider-state", "protonpass-host"),
      hostName: hostname(),
      installCli: protonPassCliTarget
        ? (signal) =>
            managedProtonPassCli({
              directory: join(app.getPath("userData"), "provider-state", "protonpass-cli"),
              target: protonPassCliTarget,
              signal,
            })
        : null,
    }),
  ]);
  await runCauseEffect(passwordManagers.load());
  teardown.push(TEARDOWN_ORDER.passwordManagers, "the password managers", () =>
    runCauseEffect(passwordManagers.dispose()),
  );
  const gmailPreference = createGmailPreferenceStore(join(app.getPath("userData"), GMAIL_PREFERENCE_FILE));
  await runCauseEffect(gmailPreference.load());
  const gmailCredentials = new GatewayCredentialStore(
    join(app.getPath("userData"), GMAIL_CREDENTIAL_FILE),
    secretCipher,
  );
  if (!(await gmailCredentials.load())) logger.warn("The saved Gmail app passwords cannot be read.");
  const gmail = new GmailService({
    store: gmailPreference,
    credentials: gmailCredentials,
    agentExists: (agentId) => store.get(agentId) !== undefined,
  });
  const gmailAccessKept = () =>
    Effect.sync(() => logger.warn("Could not save that a deleted agent has no Gmail access."));
  await Effect.runPromise(gmail.forgetMissingAgents().pipe(Effect.catch(gmailAccessKept)));
  teardown.push(TEARDOWN_ORDER.gmail, "the Gmail connections", () => gmail.dispose());
  const statementTimings = new StatementTimings();
  const tables = new AgentTables({
    sharedRoot: store.sharedRoot,
    supervisor: new AgentDatabaseSupervisor({
      spawnHost: spawnAgentDatabaseHost,
      onStatementSettled: (durationMs, request) => {
        statementTimings.record(durationMs);
        perfTime(`agentdb.${request}`, durationMs);
      },
      onHostStartFailed: ({ reason, output, consecutiveFailures, retryAfterMs }) =>
        logger.warn(
          `The shared data process ${reason} (failed starts in a row: ${consecutiveFailures}, next start after ${retryAfterMs} ms).`,
          output.length > 0 ? `Its last output: ${output}` : "It wrote no output.",
        ),
    }),
  });
  const resolveCuaDriverExecutable = () => {
    const installDirectory = process.env.CUA_DRIVER_RS_INSTALL_DIR ?? process.env.CUA_DRIVER_BIN_DIR;
    const localAppDataDirectory = process.env.LOCALAPPDATA;
    return resolveCuaDriver({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      sourceRoot: resolve(__dirname, "../.."),
      platform: process.platform,
      architecture: process.arch,
      homeDirectory: homedir(),
      pathVariable: process.env.PATH ?? null,
      overrides: [process.env.MARION_CUA_DRIVER_PATH, process.env.CUA_DRIVER_PATH],
      ...(installDirectory === undefined ? {} : { installDirectory }),
      ...(localAppDataDirectory === undefined ? {} : { localAppDataDirectory }),
      applicationsDirectory: "/Applications",
    });
  };
  const computerUseForegroundInput =
    process.platform === "linux" &&
    !cuaDriverDrivesWayland(process.platform) &&
    !hasSeparateAgentDisplay(process.platform);
  const cuaDriver = new CuaDriverRuntime({
    actionTap: new CuaDriverActionTap(Date.now, undefined, compactScreenshot, computerUseForegroundInput),
    executable: await Effect.runPromise(resolveCuaDriverExecutable()),
    resolveExecutable: resolveCuaDriverExecutable,
    commandAlias: cuaDriverCommandAlias({
      platform: process.platform,
      isPackaged: app.isPackaged,
      appImagePath: process.env.APPIMAGE ?? null,
      userDataPath: app.getPath("userData"),
    }),
    endpoint: await runCauseEffect(
      resolveCuaDriverEndpoint({
        platform: process.platform,
        userDataPath: app.getPath("userData"),
        temporaryDirectory: tmpdir(),
        runtimeDirectory: process.env.XDG_RUNTIME_DIR ?? null,
      }),
    ),
    supported: isSupportedCuaDriverTarget(process.platform, process.arch),
    hostBundleId: app.isPackaged ? APP_BUNDLE_ID : DEVELOPMENT_BUNDLE_IDENTIFIER,
    platform: process.platform,
    onDiagnostic: (message) => {
      Effect.runFork(appendRemoteDiagnosticLog(join(app.getPath("userData"), "logs", "remote"), "cua-driver", message));
    },
    quitting,
  });
  teardown.push(TEARDOWN_ORDER.cuaDriver, "the Computer Use driver", () => runCauseEffect(cuaDriver.stop()));
  const computerUseDisplayAwake = new ComputerUseDisplayAwake({
    turnRunning: () => service.earliestRunningTurnStartedAt() !== null,
    start: () => powerSaveBlocker.start("prevent-display-sleep"),
    stop: (id) => powerSaveBlocker.stop(id),
  });
  if (process.platform === "darwin") cuaDriver.onToolCall(() => computerUseDisplayAwake.noteToolCall());
  teardown.push(TEARDOWN_ORDER.cuaDriver, "the Computer Use display hold", () => computerUseDisplayAwake.release());
  const computerUseReads = new CuaDriverDaemonClient(() =>
    cuaDriver.mcpServerForProviders() ? cuaDriver.socketPath() : null,
  );
  const computerUseTeach = new CuaDriverDaemonClient(
    () => (cuaDriver.mcpServerForProviders() ? cuaDriver.tapAddress() : null),
    { sessionId: TEACH_REPLAY_SESSION_ID, timeoutMs: TEACH_REPLAY_TIMEOUT_MS },
  );
  teardown.push(TEARDOWN_ORDER.computerUseHighlight, "the Computer Use teach replay", () =>
    Effect.runPromise(computerUseTeach.close()),
  );
  let computerUseWindows: unknown = null;
  const computerUseHighlight = new ComputerUseHighlightController({
    createWindow: createComputerUseHighlightWindow,
    loadWindow: loadComputerUseHighlightRenderer,
    place: sendComputerUseHighlightPlacement,
    displays: computerUseDisplays,
    idle: () => service.earliestRunningTurnStartedAt() === null,
    readPointer: () => {
      const pointer = cuaDriver.lastPointer(COMPUTER_USE_CURSOR_MAX_AGE_MS);
      const point = pointer ? pointerOnDesktop(pointer, computerUseWindows) : null;
      return point ? computerUseDesktopPoint(point) : null;
    },
    readTarget: (previous) =>
      Effect.gen(function* () {
        if (!cuaDriver.mcpServerForProviders()) return null;
        const turnStartedAt = service.earliestRunningTurnStartedAt();
        if (turnStartedAt === null) return null;
        const session = liveSession(yield* computerUseReads.sessions(), (Date.now() - turnStartedAt) / 1000);
        if (!session) return null;
        const windows = yield* computerUseReads.listWindows();
        computerUseWindows = windows;
        const action = cuaDriver.lastAction(COMPUTER_USE_ACTION_MAX_AGE_MS);
        return chooseTarget({
          windows,
          session,
          action,
          ownPid: process.pid,
          ownCoveringWindowIds: computerUseCoveringWindowIds(),
          previous,
          toDesktop: computerUseDesktopRect,
        });
      }),
  });
  teardown.push(TEARDOWN_ORDER.computerUseHighlight, "the Computer Use highlight", async () => {
    computerUseHighlight.destroy();
    await Effect.runPromise(computerUseReads.close());
  });
  const agentsShareDisplay = !hasSeparateAgentDisplay(process.platform);
  const drawsComputerUseHighlight = agentsShareDisplay && (process.platform !== "linux" || x11OverlaysShow());
  const computerUsePermissionHelp = new ComputerUsePermissionHelpWindowController({
    createWindow: () =>
      createComputerUsePermissionHelpWindow(language.translate, () => localeDirection(language.locale)),
    loadWindow: loadComputerUsePermissionHelpRenderer,
    bundlePath: () => applicationBundlePath(app.getPath("exe"), process.platform),
    bundleIcon: async (path) => {
      const resources = join(path, "Contents", "Resources");
      const names: string[] = await readdir(resources).catch(() => []);
      const iconName = applicationIconName(path, names);
      const icon = iconName ? nativeImage.createFromPath(join(resources, iconName)) : nativeImage.createEmpty();
      return (icon.isEmpty() ? nativeImage.createFromPath(appIconPath) : icon).resize({ width: 32, height: 32 });
    },
    revealPath: (path) => shell.showItemInFolder(path),
  });
  teardown.push(TEARDOWN_ORDER.computerUsePermissionHelp, "the Computer Use permission help", () => {
    computerUsePermissionHelp.close();
  });
  const providerTempDirectory = join(app.getPath("userData"), "provider-temp");
  const processLauncher = process.platform === "win32" ? new ProcessLauncher() : null;
  if (processLauncher)
    teardown.push(TEARDOWN_ORDER.processLauncher, "the process launcher", () => processLauncher.dispose());
  performance.mark("marion:services.computer-use");
  if (process.platform === "win32") await Effect.runPromise(sweepProviderTemp(providerTempDirectory));
  const agentApiKeys = new AgentApiKeys(join(app.getPath("userData"), "agent-api-keys"), vault.items);
  await Effect.runPromise(agentApiKeys.registerSaved());
  await Effect.runPromise(
    agentApiKeys.syncVault().pipe(logFailure(logger, "The agent API keys did not sync with the vault.")),
  );
  let workflowTriggers: WorkflowTriggers | null = null;
  const pluginCatalog = new PluginCatalogService({
    bundled: await Effect.runPromise(
      loadCatalogPluginServers(
        app.isPackaged
          ? join(process.resourcesPath, "plugin-catalog")
          : resolve(__dirname, "../../resources/plugin-catalog"),
      ),
    ),
  });
  providerRuntimes.setCatalogNpxApps(
    (config) =>
      config.transport === "stdio" &&
      config.command === "npx" &&
      catalogPluginSlug(config, pluginCatalog.servers(), homedir()) !== null,
  );
  const workflowStore = new WorkflowStore({
    database: store.database,
    nextDueAt: workflowScheduleDueAt(() => serverTimezone.effective()),
  });
  const workflowRuns = new WorkflowRunStore({ database: store.database });
  const userData = app.getPath("userData");
  const storageSources = {
    libraryFiles: () => new Set(Object.keys(libraryFolders.getSnapshot().placement)),
    roots: {
      database: store.database.path,
      downloads: store.downloadsRoot,
      caches: ["remote-attachments", "remote-shared-files", "remote-workspace-files"].map((name) =>
        join(userData, name),
      ),
      logs: [
        join(userData, "logs", "remote"),
        join(userData, "logs", "update"),
        join(userData, "logs", "providers"),
        join(userData, "logs", "agents"),
        join(userData, "logs", "main"),
      ],
      runtimes: providerRuntimesRoot,
      data: userData,
    },
    database: () => store.database.connection,
    mailbox,
    agents: () => service.listAgents(),
    channelFiles: (channelId: string) =>
      service.channels.store.exists(channelId)
        ? service.channels.store.messages(channelId).flatMap((entry) =>
            (entry.message.attachments ?? []).map((attachment) => ({
              attachmentId: attachment.id,
              messageId: entry.id,
            })),
          )
        : null,
    workflowFiles: () =>
      workflowFileOwners({
        outputs: () => workflowRuns.mediaOutputs(),
        workflows: () => workflowStore.list(),
        folders: (workflowIds) => workflowFolders.getSnapshot({ workflowIds }),
      }),
  };
  const storageUsage = new StorageUsageService(new StorageUsageScanner(storageSources), storageSources);
  teardown.push(TEARDOWN_ORDER.storageUsage, "storage scans", () => Effect.runPromise(storageUsage.dispose()));
  const libraryFoldersService = new LibraryFoldersService({
    store: libraryFolders,
    storage: storageUsage,
    agents: () => service.listAgents(),
  });
  const marionLifeKey = new VoiceApiKeyStore({
    path: join(app.getPath("userData"), MARION_LIFE_KEY_FILE),
    cipher: secretCipher,
  });
  await runCauseEffect(marionLifeKey.load());
  let marionCodeForBuilders: MarionCodeService | null = null;
  let syncMarionCodeSettings: () => void = () => undefined;
  const marionCodeUnavailable = (detail: string) =>
    new ToolOperationFailed({
      cause: new Error(sourceText("error.agent.coderMarionCodeUnavailable", { detail })),
    });
  const marionCodeClient = new MarionCodeClient({
    connect: (mode) =>
      (mode === "start" ? marionCodeForBuilders?.startedConnection() : marionCodeForBuilders?.connection()) ??
      Effect.succeed(null),
  });
  const desktopSessionContinuer = new DesktopSessionContinuer({
    connection: () =>
      Effect.runPromise(
        marionCodeForBuilders?.startedConnection() ?? Effect.succeed<MarionCodeConnection | null>(null),
      ),
    dispatch: (input) => Effect.runPromise(marionCodeClient.dispatchMessage(input)),
    existingThreads: (threadIds) => Effect.runPromise(marionCodeClient.existingThreads(threadIds, "running")),
    path: join(app.getPath("userData"), DESKTOP_CONTINUATIONS_FILE),
    spareFolder: () => join(filesHome, "Marion", "Desktop sessions"),
    home: filesHome,
  });
  const desktopSessionOverrides = new DesktopSessionOverrides(join(app.getPath("userData"), DESKTOP_OVERRIDES_FILE));
  await Promise.all([desktopSessionContinuer.load(), desktopSessionOverrides.load()]);
  const externalSessions = createExternalSessions(
    (provider) => providerRuntimes.executablePath(provider) ?? null,
    desktopSessionContinuer,
    desktopSessionOverrides.of,
  );
  const selfBuildSessions = new SelfBuildSessions({
    connection: () => marionCodeForBuilders?.connection() ?? Effect.succeed(null),
    path: join(app.getPath("userData"), SELF_BUILD_SESSIONS_FILE),
  });
  await selfBuildSessions.load();
  const builderProviderInstances = new BuilderProviderInstances(marionCodeClient, (agentId, provider) => {
    const agentProvider = CODER_DEFAULTS[provider].agentProvider;
    const account = service.builderAccount(agentId, agentProvider);
    const variables = isProviderEnvironmentProvider(agentProvider)
      ? providerEnvironmentSetting.resolve(agentProvider)
      : {};
    const savedKey = account
      ? {}
      : builderSavedKeyEnvironment(
          provider,
          providerCredentials.get(agentProvider),
          variables,
          service.claudeSignInUsesSavedKey(),
        );
    return {
      accountId: account?.accountId ?? null,
      environment: { ...account?.environment, ...savedKey, ...variables },
    };
  });
  const coderRelay = new CoderRelay({
    path: join(app.getPath("userData"), CODER_FOLDERS_FILE),
    threads: new BuilderThreadRuns(marionCodeClient),
    prepare: () =>
      Effect.suspend(() => {
        const server = marionCodeForBuilders;
        if (!server) return Effect.fail(marionCodeUnavailable(""));
        return server
          .ensureStarted()
          .pipe(
            Effect.flatMap((status) =>
              status.state === "ready" ? Effect.void : Effect.fail(marionCodeUnavailable(status.error ?? "")),
            ),
          );
      }),
    commandAvailable: (command) => marionCodeForBuilders?.commandAvailable(command) ?? Effect.succeed(false),
    ollamaServer: () =>
      checkOllamaServer(ollamaServerAddress({ ...process.env, ...githubConnector.agentEnvironment() })),
    localMemory: () => localMemory,
    providerInstance: (agentId, provider) => builderProviderInstances.instanceFor(agentId, provider),
    compactionWindowTokens: () => claudeCompactWindow.get().tokens,
    agentCompaction: (agentId) => service.listAgents().find((agent) => agent.id === agentId)?.compaction,
    offProviders: () => providerUse.off(),
    hiddenProviders: () => providerUse.hidden(),
    runEnded: () => syncMarionCodeSettings(),
    planUsage: (provider) =>
      service.getProviderAccountUsage().pipe(
        Effect.map((usage) => accountSessionUsage(usage, provider)),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not read the plan usage for a Builder run.", cause).pipe(Effect.as(null)),
        ),
      ),
    report: (agentId, recovery) => service.reportBuilderThreadRun(agentId, recovery),
    resume: (agentId, recovery) => service.resumeCoderRun(agentId, recovery),
    fullAccess: () => fullAccess.enabled(),
    builderSkillsDirectory: join(dirname(store.sharedRoot), BUILDER_SKILLS_FOLDER),
    finished: (run, report, startedAt) => {
      if (run.provider !== "claude") return;
      const agent = service.listAgents().find((candidate) => candidate.id === run.agentId);
      void Effect.runPromise(
        marionLife.recordSession({
          id: `ask:${run.agentId}:${report.runId}:${startedAt}`,
          kind: "ask_subscription",
          request: run.prompt,
          reply: report.text || null,
          status: report.status,
          error: report.error,
          startedAt,
          endedAt: Date.now(),
          model: run.model,
          modelLabel: null,
          effort: run.effort,
          agentId: run.agentId,
          agentName: agent?.name ?? null,
          agentJob: agent?.title ?? null,
          chatId: agent?.threadId ? `${agent.id}:${agent.threadId}` : null,
          folder: { name: basename(run.folder), path: run.folder },
          role: "worker",
          agent: null,
          groupId: null,
        }),
      );
    },
  });
  await runCauseEffect(coderRelay.load());
  const marionCodeSwitchedOff = () =>
    switchedOffForMarionCode(
      providerUse.notShown(),
      coderRelay.running().flatMap((run) => (run.provider === undefined ? [] : builderEngineProviders(run.provider))),
    );
  teardown.push(TEARDOWN_ORDER.coderRelay, "coder relays", () => {
    coderRelay.dispose();
    marionCodeClient.dispose();
    selfBuildSessions.dispose();
  });
  const linuxComputerSettings = linuxComputersStore(join(app.getPath("userData"), LINUX_COMPUTER_SETTINGS_FILE));
  await runCauseEffect(linuxComputerSettings.load());
  const dockerCli = spawnDockerCli();
  const linuxComputerOwnerId = linuxComputerOwner(app.getPath("userData"));
  const linuxComputers: LinuxComputerService = new LinuxComputerService({
    settings: linuxComputerSettings,
    owner: linuxComputerOwnerId,
    claimsUnmarkedDisks: app.isPackaged,
    cli: dockerCli,
    image: LINUX_COMPUTER_IMAGE,
    imageSource: app.isPackaged ? join(process.resourcesPath, "desktop") : resolve(__dirname, "../../desktop"),
    runtime: makeDockerRuntime({
      cli: dockerCli,
      image: LINUX_COMPUTER_IMAGE,
      owner: linuxComputerOwnerId,
      shareFolder: (agentId) => linuxComputers.shareFolder(agentId),
      mayStart: () => {
        if (localMemory.level("local") === "ok") return true;
        localMemory.noteWaiting("local");
        return false;
      },
    }),
    agents: () => service.listAgents(),
    observeControl: (agentId, control, probe) => taskTeach?.observeLinux(agentId, control, probe),
    teachProbe: (agentId) => taskTeach?.recordsFor(agentId) === true,
    changed: (overview) => {
      broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.linuxComputer.changed, overview);
    },
  });
  linuxComputers.start();
  teardown.push(TEARDOWN_ORDER.linuxComputers, "the Linux computers", () => linuxComputers.dispose());
  const ollamaAddress = ollamaServerAddress(process.env);
  const otherOllamaClient = otherOllamaClients(ollamaAddress, process.platform);
  const localMemory = new LocalRamGuard({
    readings: {
      memory: () => readMachineMemory(process.platform),
      pressure: memoryPressureReader(process.platform),
      models: ollamaModelsReader(
        ollamaAddress,
        undefined,
        marionCodeOllamaModels(() => marionCodeForBuilders?.connection() ?? Effect.succeed(null)),
      ),
    },
    unloading: {
      inUse: () =>
        Effect.suspend(() =>
          ollamaInUse() || service.runsLocalModel() || coderRelay.usesLocalModel()
            ? Effect.succeed(true)
            : otherOllamaClient(),
        ),
      unload: ollamaModelUnloader(ollamaAddress),
    },
    settings: () => workloadSettings.get(),
    onError: (message, error) => logger.warn(message, toLogValue(error)),
  });
  localMemory.onSnapshot((snapshot) => {
    broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.marionStats.memoryChanged, snapshot);
  });
  let modelServer: LocalMemorySnapshot["modelServer"] | null = null;
  localMemory.onSnapshot((snapshot) => {
    const started = modelServer === "absent" && snapshot.modelServer === "running";
    modelServer = snapshot.modelServer;
    if (started) Effect.runFork(service.refreshProvider("ollama").pipe(Effect.ignore));
  });
  workloadSettings.onChange(() => {
    Effect.runFork(localMemory.tick());
  });
  localMemory.start();
  teardown.push(TEARDOWN_ORDER.localMemory, "the memory monitor", () => Effect.runPromise(localMemory.stop()));
  const quotaFloorFile = join(app.getPath("userData"), QUOTA_FLOOR_STATE_FILE);
  const quotaFloor = new QuotaFloorGuard({
    reservePercent: () => geminiReserve.get().percent,
    stateFile: quotaFloorFile,
  });
  teardown.push(TEARDOWN_ORDER.quotaFloor, "the Gemini quota floor", () => quotaFloor.dispose());
  const geminiBatchKey = geminiBatchKeyControl(providerCredentials, () => service.notifyAgentEnvironmentChanged());
  const service: AgentService = new AgentService({
    store,
    mailbox,
    browser,
    usageReportWorkerPath: join(__dirname, "usage-report-worker.js"),
    finishCheck: true,
    cacheExpiryCompaction: () => cacheExpiryCompaction.get().enabled,
    visualPreview: new ChatVisualPreviewer(),
    avatarDecoder: (bytes) => !nativeImage.createFromBuffer(Buffer.from(bytes)).isEmpty(),
    setCommitCoAuthor: (enabled) => agentDefaultsSettings.update({ commitCoAuthor: enabled }),
    clearPictureBackground: (bytes) => {
      const picture = nativeImage.createFromBuffer(Buffer.from(bytes));
      if (picture.isEmpty()) return null;
      const size = picture.getSize();
      const pixels = picture.toBitmap();
      if (!clearFlatBackground(pixels, size.width, size.height)) return null;
      return nativeImage.createFromBitmap(pixels, size).toPNG();
    },
    fitImage: fitImageForAgent,
    videoReader: new VideoReader({
      runtimeDirectory: join(app.getPath("userData"), "runtimes", "yt-dlp"),
      target: runtimeTarget(process.platform, process.arch),
      transcribe: (audio) => {
        if (voiceServer.dictates()) return voiceServer.transcribe(audio, voice.getSettings().language);
        return voice.getModelStatus().pipe(
          Effect.flatMap((status) =>
            status.phase === "ready" && (isLocalVoiceModelId(status.modelId) || isGroqVoiceModelId(status.modelId))
              ? voice.transcribe(audio)
              : Effect.fail(
                  new VoiceOperationError({
                    cause: new Error(sourceText("error.voice.videoModelMissing")),
                  }),
                ),
          ),
        );
      },
    }),
    marketplaceAppServer: (appId) => {
      const listed = pluginCatalog.servers().filter((server) => server.slug === appId);
      const [server] = listed;
      if (!server || listed.length !== 1) return null;
      const config = service.listMcpServers().find((saved) => catalogPluginSlug(saved, listed, homedir()) === appId);
      return config ? { config, setupSteps: server.setupSteps } : null;
    },
    passwordManagerConnected: (manager) => {
      if (manager === "onepassword") return onePasswordConnector.connected();
      if (manager === "bitwarden") return bitwardenConnector.connected();
      return passwordManagers.list().some((status) => status.manager === manager && status.state === "connected");
    },
    mcpAgentAccess: (mcpServerId, agentId) => mcpAccessStore.allowsAgent(mcpServerId, agentId),
    hiddenModels: (provider) => modelVisibility.hiddenIn(provider),
    modelDefaults,
    universalTeam,
    prepareMcpTest: (config) =>
      prepareToolRuntimeForTest(config, {
        startToolRuntimes: () => {
          Effect.runFork(providerRuntimes.ensureToolRuntimes());
        },
        ensureToolRuntimesReady: () => providerRuntimes.ensureToolRuntimesReady(),
        toolRuntimes: () => providerRuntimes.mcpToolRuntimes(),
      }),
    screenCapture: hasSeparateAgentDisplay(process.platform)
      ? null
      : new ScreenCapturer({
          platform: process.platform,
          screenAccess: () => systemPreferences.getMediaAccessStatus("screen"),
          displays: () => screen.getAllDisplays(),
          primaryDisplayId: () => screen.getPrimaryDisplay().id,
          getSources: (options) => desktopCapturer.getSources(options),
        }),
    hostMemory: null,
    localMemory,
    parallelReplies: () => workloadSettings.get().parallelReplies,
    hostTurnLimits,
    agentCursorDrawn: drawsComputerUseHighlight,
    computerUseOnWayland: agentsShareDisplay && cuaDriverDrivesWayland(process.platform),
    computerUseInputRefused: () => agentsShareDisplay && cuaDriver.waylandInputRefused(),
    computerUseForegroundInput,
    computerUseMissingPermissions: () => cuaDriver.missingPermissions(),
    requestTimeoutMs: 30_000,
    offProviders: providerUse.off(),
    hiddenProviders: providerUse.hidden(),
    hiddenProvidersSaved: () => providerUse.hiddenSaved(),
    saveProviderHidden: (provider, hidden) =>
      providerUse.setHidden(provider, hidden).pipe(
        Effect.tap(() => Effect.sync(() => syncMarionCodeSettings())),
        Effect.mapError((error) => new AgentLifecycleFailed({ operation: "saveProviderHidden", cause: error.cause })),
      ),
    providerAccounts,
    saveProviderUse: (provider, on) =>
      providerUse.set(provider, on).pipe(
        Effect.tap(() => providerRuntimes.providerUseChanged()),
        Effect.tap(() => Effect.sync(() => syncMarionCodeSettings())),
        Effect.mapError((error) => new AgentLifecycleFailed({ operation: "saveProviderUse", cause: error.cause })),
      ),
    installedCliProviders: providerUse.installed(),
    saveInstalledCliChoice: (provider, installed) =>
      isManagedRuntimeProvider(provider)
        ? providerUse
            .setInstalled(provider, installed)
            .pipe(
              Effect.mapError(
                (error) => new AgentLifecycleFailed({ operation: "saveInstalledCliChoice", cause: error.cause }),
              ),
            )
        : Effect.void,
    preferredProvider: setupState.preferredProvider ?? "codex",
    bundledExecutables: providerRuntimes.bundledExecutables(),
    prepareAgentWorkspace: (agent) =>
      Effect.gen(function* () {
        yield* skillCreator.syncAgent(agent);
        yield* dataSkill.syncAgent(agent);
        for (const skill of coreSkills) yield* skill.syncAgent(agent);
      }),
    sidebarLayout,
    libraryFolders: libraryFoldersService.forAgents(),
    preferredModel: setupState.preferredModel,
    developmentDefaults: appVariant === "dev",
    credentials: {
      apiKey: (provider) => providerCredentials.get(provider),
      accountKeys: {
        get: (provider, accountId) => providerCredentials.accountKey(provider, accountId),
        set: (provider, accountId, key) => providerCredentials.setAccountKey(provider, accountId, key),
      },
      promptCacheTtl: () => promptCacheTtl.get().ttl,
      claudeUserSetup: () => claudeUserSetup.get().enabled,
      claudeCompactWindow: () => claudeCompactWindow.get().tokens,
      providerEnvironment: (provider) => providerEnvironmentSetting.resolve(provider),
      customProviders: withAutomaticOllama(
        () => modelReasoning.configs(),
        () => ollamaServerAddress(process.env),
      ),
      customAgents: () => customAgents.configs(),
      mcpServers: () => service.enabledMcpServers(),
      mcpToolRuntimes: () => providerRuntimes.mcpToolRuntimes(),
      mcpOAuth,
      mcpOAuthProxySettings,
      appVersion: app.getVersion(),
      providerStateDirectory: join(app.getPath("userData"), "provider-state"),
      ...(process.platform === "win32" ? { providerTempDirectory } : {}),
      ...(processLauncher ? { launchProcess: processLauncher.launch } : {}),
      serverEnvironment,
      agentEnvironment: (inherited, gitConfig) => ({
        ...agentDisplayEnvironment(process.platform),
        ...githubConnector.agentEnvironment(inherited, gitConfig),
        [QUOTA_FLOOR_FILE_ENV]: quotaFloorFile,
        ...geminiBatchKey.environment(),
      }),
    },
    computerUseMcpServer: () => cuaDriver.mcpServerForProviders(),
    githubConnector: {
      mcpServer: () => githubConnector.mcpServer(),
      mcpAuthorization: () => githubConnector.mcpAuthorization().pipe(toMcpGatewayFailed),
    },
    selfBuildSessions,
    personalTools: {
      coder: coderRelay,
      cloud: createClaudeCloudHost({
        gitEnvironment: () => githubConnector.agentEnvironment(process.env),
        checkoutRoot: join(app.getPath("userData"), "provider-state", "cloud-checkouts"),
      }),
    },
    linuxComputer: linuxComputers.toolsHost,
    mcpServerKeys: {
      authorization: (mcpServerId) => (mcpServerId === MARION_LIFE_MCP_SERVER_ID ? marionLifeKey.get() : null),
    },
    passwordVault: passwordVaultRouter([
      { prefix: "", name: PASSWORD_MANAGER_BRANDS.onepassword, vault: onePasswordConnector },
      { prefix: "bitwarden:", name: PASSWORD_MANAGER_BRANDS.bitwarden, vault: bitwardenConnector },
      ...passwordManagers.routes(),
      { prefix: "marion:", name: "the Marion Agent Vault", vault: vault.logins },
    ]),
    vaultItems: vault.items,
    linkWallet: linkAccount,
    agentApiKeys,
    localSkillTools: () => localSkillTools(skills),
    browserProfiles: () => agentBrowserProfiles,
    crm: () => crmHandle,
    crmAgentVisibleToMembers: () => false,
    gmail: () => gmail,
    billing: () => billingToolHost,
    reviewSkills: (agentId) => skills.listInstalledForChatTags(agentId),
    reviewSkillsFull: (agentId) =>
      skills.lockedSkillIds(agentId).pipe(Effect.map((ids) => ids.length >= INPUT_LIMITS.agentSkills)),
    routineFlowTools: () => routineFlowRuntime,
    workflowTools: () => workflowRuntime,
    webhookRoutines: () => agentWebhookRoutineWriter(events),
    approvalAutomation,
    busyMessageMode: () => busyMessageMode.get().mode,
    agentMemoryLimit: () => agentMemoryLimit.get().limit,
    memoryReviewInterval: () => memoryReview.get().interval,
    quotaFloor,
    skillLearning: () => skillLearning.get().mode,
    userBrowsing: {
      pending: (agentId) => (browsingMemory.get().enabled ? userBrowsing.pending(agentId) : Effect.succeed([])),
      reviewed: (agentId, through) => userBrowsing.reviewed(agentId, through),
      forgetAgent: (agentId) => userBrowsing.forgetAgent(agentId),
    },
    skillLearner: () => localSkillLearner(skills),
    learning: {
      settings: learningPreference,
      changed: () => learningChanged(),
      embedder: new OllamaEmbedder({
        origin: ollamaAddress,
        mayEmbed: (modelName) =>
          Effect.sync(() => {
            const snapshot = localMemory.snapshot();
            return (
              embeddingRefusal({
                snapshot,
                modelLoaded: snapshot.models.some(({ name }) => namesSameOllamaModel(name, modelName)),
                localChatBusy: ollamaInUse() || service.runsLocalModel() || coderRelay.usesLocalModel(),
              }) === null
            );
          }),
      }),
      universalSkillIds: () => universalTeam.skillIds(),
      skills: {
        list: (agentId) =>
          skills
            .listInstalledForChatTags(agentId)
            .pipe(Effect.map((installed) => installed.filter((skill) => !isBuiltInSkill(skill)))),
        read: (skillId) =>
          localSkillLearner(skills)
            .read(skillId)
            .pipe(
              Effect.map((source) => ({
                skillId,
                revision: source.revision,
                description: source.description,
                instructions: source.instructions,
              })),
            ),
        revert: (agentId, snapshot) =>
          Effect.gen(function* () {
            const learner = localSkillLearner(skills);
            const current = yield* learner.read(snapshot.skillId);
            yield* learner.save(agentId, {
              action: "update",
              skillId: snapshot.skillId,
              expectedRevision: current.revision,
              description: snapshot.description,
              instructions: snapshot.instructions,
            });
          }),
        remove: (agentId, skillId) => skills.uninstall({ agentId, skillId, removeModified: true }),
        reinstall: (agentId, skillId, revision) =>
          skills.installLocal({ agentId, skillId, revision }).pipe(Effect.asVoid),
      },
    },
    responseStyle: () => serverPersonality.responseStyle(),
    timezone: () => serverTimezone.effective(),
    chosenTimezone: () => serverTimezone.get().timezone,
    extraRoutineSources: () => (workflowTriggers ? [workflowTriggers] : []),
    deleteWithRevokedApproval: (agentId, remove) =>
      Effect.suspend(() => {
        const workflowIds = workflowStore.workflowsOfAgent(agentId);
        return approvalAutomation.deleteAgent(agentId, remove).pipe(
          toAgentRemovalFailed,
          Effect.tap(() =>
            Effect.sync(() => {
              for (const workflowId of workflowIds) service.notifyWorkflowsChanged(workflowId);
            }),
          ),
        );
      }),
    tables,
  });
  teardown.push(TEARDOWN_ORDER.service, "the agent service", () => runCauseEffect(service.stop()));
  serverPersonality.onChange(() => service.responseStyleChanged());
  hostTurnLimits.onChange(() => service.turnLimitsChanged());
  let skillRevision = skillLearning.get().mode === "automatic";
  skillLearning.onChange(({ mode }) => {
    if ((mode === "automatic") === skillRevision) return;
    skillRevision = mode === "automatic";
    service.skillRevisionChanged();
  });
  const agentMemoryLimitSetting = reloadingAgentMemoryLimit(agentMemoryLimit, service);
  promptCacheTtl.onChange(() => service.notifyProviderSettingsChanged());
  const cacheExpiryCompactionSetting = cacheExpiryCompactionControl(cacheExpiryCompaction);
  const claudeUserSetupSetting = claudeUserSetupControl(claudeUserSetup, () => service.notifyProviderSettingsChanged());
  const claudeCompactWindowSetting = claudeCompactWindowControl(claudeCompactWindow, () =>
    service.notifyProviderSettingsChanged(),
  );
  const geminiReserveSetting = geminiReserveControl(geminiReserve, () => quotaFloor.reserveChanged());
  const modelVisibility = new ModelVisibility({
    path: join(app.getPath("userData"), MODEL_VISIBILITY_PREFERENCE_FILE),
    catalog: modelReleaseCatalog,
    listModels: () => service.listModels(),
    listAgents: () => service.listAgents(),
    customEndpoints: () => customProviders.list(),
    modelsChanged: () => service.notifyProviderSettingsChanged(),
  });
  await runCauseEffect(modelVisibility.load());
  const turnAnswer = (agentId: string, turnId: string): string | null =>
    latestTurnAnswer(store.database.readTurnAssistantMessages(agentId, turnId), turnId)?.text ?? null;
  const automation = new AutomationServer({
    root: store.automationRoot,
    listAgents: () => service.listAgents(),
    agentDefaults: () => agentDefaults.get(),
    listModels: () => service.listModels(),
    providerStatuses: () => service.getStatus().providers ?? [],
    listRoutines: (agentId) => service.listRoutines(agentId),
    runRoutine: (input) => service.runRoutineFromAutomation(input),
    sendMessage: (input) => service.sendMessage(input),
    getLocalAttention: (agentId) => service.getLocalAttention(agentId),
    respondToLocalAttention: (agentId, input) => service.respondToLocalAttention(agentId, input),
    delivery: (deliveryId) => mailbox.getDelivery(deliveryId)?.delivery ?? null,
    turnAnswer,
    updateAgent: (input) => service.updateAgent(input),
    clearAgentContext: (agentId) => service.clearAgentContext(agentId),
  });
  await Effect.runPromise(automation.removeStaleFiles());
  service.on("event", (event) => {
    if (event.type === "agents-changed") Effect.runFork(automation.requestSync());
  });
  teardown.push(TEARDOWN_ORDER.automation, "the automation server", () => Effect.runPromise(automation.stop()));
  const stopHandoff = (agentId: string, deliveryId: string) => {
    const found = mailbox.getDelivery(deliveryId)?.delivery;
    if (
      !found ||
      found.status === "completed" ||
      found.status === "failed" ||
      found.status === "interrupted" ||
      found.status === "cancelled"
    )
      return Effect.void;
    return found.status !== "queued" && found.turnId
      ? service.interrupt(agentId, found.turnId)
      : service.cancelQueuedMessage(agentId, deliveryId);
  };
  const routineFlowRuntime = await Effect.runPromise(
    createRoutineFlows({
      store: new RoutineFlowStore({ database: store.database }),
      routines: routineFlowRoutines(new AgentRoutineStore(store.database)),
      delivery: (deliveryId) => {
        const found = mailbox.getDelivery(deliveryId)?.delivery;
        return found ? { status: found.status, turnId: found.turnId, error: found.error } : null;
      },
      turnAnswer,
      agentName: (agentId) => store.list().find((agent) => agent.id === agentId)?.name ?? agentId,
      sendHandoff: (input) => service.enqueueRoutineHandoff(input),
      stopRoutineRun: (input) => service.stopRoutineRun(input),
      stopDelivery: stopHandoff,
      changed: (agentIds) => {
        for (const agentId of agentIds) service.notifyRoutineFlowsChanged(agentId);
      },
    }),
  );
  teardown.push(TEARDOWN_ORDER.routineFlows, "the routine flows", () => Effect.runPromise(routineFlowRuntime.close()));
  const githubRest = createGitHubRest({
    fetch: (url, init) => fetch(url, init),
    tokens: (repository) => githubConnector.repositoryTokens(repository),
  });
  const workflowGitHub = workflowGitHubDirectory(() => githubConnector.workflowCatalog(), githubRest);
  const workflowNotices = new EventEmitter<{ notice: [WorkflowNotice] }>();
  const gatewayCredentials = new GatewayCredentialStore(
    join(app.getPath("userData"), MESSAGING_GATEWAYS_FILE),
    secretCipher,
  );
  await gatewayCredentials.load();
  const imessageSender = createIMessageSender();
  const messagingGateways: MessagingGateways = new MessagingGateways({
    store: new GatewayStore(store.database),
    credentials: gatewayCredentials,
    agents: gatewayAgentPort(service, store.database),
    drivers: gatewayDrivers({
      imessageDatabasePath:
        (!app.isPackaged && process.env.MARION_DEV_GATEWAY_IMESSAGE_DB) ||
        join(app.getPath("home"), "Library", "Messages", "chat.db"),
      imessageSender: { send: (recipient, text) => Effect.runPromise(imessageSender.send(recipient, text)) },
      ...(app.isPackaged ? {} : { testBases: developmentGatewayBases() }),
    }),
    changed: () => {
      const views = messagingGateways.list();
      broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.messagingGateways.changed, views);
    },
  });
  teardown.push(TEARDOWN_ORDER.messaging, "the messaging gateways", () => messagingGateways.stop());
  const workflowRuntime = await Effect.runPromise(
    createWorkflows({
      store: workflowStore,
      runs: workflowRuns,
      github: new WorkflowGitHubStore({ database: store.database }),
      githubApp: () => githubAppConfig()?.slug ?? null,
      githubApi: githubRest,
      delivery: (deliveryId) => {
        const found = mailbox.getDelivery(deliveryId)?.delivery;
        return found ? { status: found.status, turnId: found.turnId, error: found.error } : null;
      },
      turnAnswer,
      sendHandoff: (input) => service.enqueueRoutineHandoff(input),
      runMacro: taskTeachMacroRunner({
        browser: () => browser,
        computer: (agentId) => (linuxComputers.toolsHost.enabled(agentId) ? linuxComputers.toolsHost.runtime : null),
        mac: (agentId) => {
          if (process.platform !== "darwin") return null;
          const agent = store.get(agentId);
          if (!agent || !agentComputerUseEnabled(agent)) return "off";
          return cuaDriver.mcpServerForProviders()
            ? cuaMacTeachPort((name, args) => computerUseTeach.call(name, args))
            : null;
        },
        progress: (progress) => {
          broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.taskTeach.progress, progress);
        },
      }),
      filePath: (attachmentId) =>
        mailbox.resolveAttachment(attachmentId).pipe(Effect.map((file) => file?.path ?? null)),
      stopDelivery: stopHandoff,
      generateText: (request) =>
        service.generateWorkflowText(request).pipe(
          Effect.mapError((failure) => ({
            message: failure.cause instanceof Error ? failure.cause.message : sourceText("error.workflow.modelFailed"),
          })),
        ),
      chooseTextModel: (request) =>
        service.chooseWorkflowModel(request).pipe(
          Effect.mapError((failure) => ({
            message: failure.cause instanceof Error ? failure.cause.message : sourceText("error.workflow.modelFailed"),
          })),
        ),
      generateMedia: (request) =>
        service.generateWorkflowMedia(request).pipe(
          Effect.mapError((failure) => ({
            message: failure.cause instanceof Error ? failure.cause.message : sourceText("error.workflow.mediaFailed"),
          })),
        ),
      sizePicture: (attachmentId, size) =>
        Effect.gen(function* () {
          const file = yield* mailbox.resolveAttachment(attachmentId);
          if (!file) return yield* Effect.fail(new Error("The generated picture is gone."));
          const source = yield* Effect.tryPromise(() => readFile(file.path));
          const bytes = yield* Effect.try(() => sizeWorkflowPicture(source, size));
          if (!bytes) return yield* Effect.fail(new Error("The generated picture could not be decoded."));
          const stored = yield* mailbox.storeGeneratedAttachment({
            bytes,
            name: "generated-image.png",
            mimeType: "image/png",
          });
          yield* mailbox
            .deleteStoredFile(attachmentId)
            .pipe(logFailure(logger, "A replaced generated picture was not deleted.", { attachmentId }));
          return stored.id;
        }).pipe(
          Effect.mapError((failure) => ({
            message: failure instanceof Error ? failure.message : String(failure),
          })),
        ),
      mediaProviders: () => service.workflowMediaProviders(),
      mediaCredits: (only) => service.workflowMediaCredits(only),
      mediaCatalog: (only) => service.workflowMediaCatalog(only),
      mediaPrice: (request) => service.workflowMediaPrice(request),
      keepPicture: (draftId, types) =>
        mailbox.keepDraft(draftId, types).pipe(
          Effect.map((kept) => (typeof kept === "string" ? kept : kept.id)),
          Effect.ensuring(Effect.sync(() => storageUsage.invalidate())),
        ),
      notify: (notice) => {
        workflowNotices.emit("notice", notice);
        forwardWorkflowNotice(notice);
      },
      channelPost: (input) => service.channels.postNote(input),
      connectionOn: (connectionId) => messagingGateways.connectionOn(connectionId),
      post: (connectionId, placeId, text) =>
        Effect.promise((stop) => messagingGateways.post(connectionId, placeId, text, stop)),
      changed: (workflowId, agentId) => service.notifyWorkflowsChanged(workflowId, agentId),
      rearm: () => service.armRoutines(),
      timezone: () => serverTimezone.effective(),
      runEnded: (end) => service.notifyWorkflowRunEnded(end),
    }),
  );
  const workflowFoldersService = new WorkflowFoldersService({ store: workflowFolders, workflows: workflowRuntime });
  const teachMonitorPath = () => {
    const path = app.isPackaged
      ? join(process.resourcesPath, "teach-monitor", "darwin", process.arch, "marion-teach-monitor")
      : join(resolve(__dirname, "../.."), "build", "teach-monitor", "darwin", process.arch, "marion-teach-monitor");
    return existsSync(path) ? path : null;
  };
  const teach = new TaskTeachService({
    recorder: teachRecorder,
    browser,
    linux: linuxComputers,
    ...(process.platform === "darwin" && teachMonitorPath()
      ? {
          macAllowed: (agentId: string) => {
            const agent = store.get(agentId);
            return agent ? agentComputerUseEnabled(agent) : false;
          },
          mac: macTeachMonitor({
            helperPath: teachMonitorPath,
            trusted: () => systemPreferences.isTrustedAccessibilityClient(false),
            missingAccess: () => {
              Effect.runFork(computerUsePermissionHelp.show("accessibility").pipe(Effect.ignore));
            },
          }),
        }
      : {}),
    workflows: workflowRuntime,
    skills: { save: (agentId, draft) => localSkillLearner(skills).save(agentId, draft) },
    agentName: (agentId) => store.get(agentId)?.name ?? null,
    state: (state) => {
      broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.taskTeach.changed, state);
    },
  });
  taskTeach = teach;
  teardown.push(TEARDOWN_ORDER.workflows, "the task recording", () => Promise.resolve(teach.dispose()));
  const workflowFiles = createWorkflowFileExporter({
    agents: () => service.listAgents(),
    channelName: (channelId) =>
      service.channels.store.ids().includes(channelId) ? service.channels.store.get(channelId).name : null,
    attachment: (fileId) => mailbox.resolveAttachment(fileId).pipe(Effect.orElseSucceed(() => null)),
    timezone: () => serverTimezone.effective(),
    appVersion: app.getVersion(),
  });
  workflowTriggers = new WorkflowTriggers({
    store: workflowStore,
    timezone: () => serverTimezone.effective(),
    start: (start) => workflowRuntime.startScheduled(start),
    changed: (workflowId) => service.notifyWorkflowsChanged(workflowId),
  });
  service.armRoutines();
  vault.onChanged(() => service.notifyVaultChanged());
  vault.onChanged(() => void Effect.runPromise(agentApiKeys.syncVault().pipe(Effect.ignore)));
  teardown.push(TEARDOWN_ORDER.workflows, "the workflows", () => {
    return Effect.runPromise(workflowRuntime.close());
  });
  const marionLifeSettings = marionLifeSettingsStore(join(app.getPath("userData"), MARION_LIFE_SETTINGS_FILE));
  const marionLifeOutbox = new MarionLifeOutboxStore(join(app.getPath("userData"), MARION_LIFE_OUTBOX_FILE));
  await runCauseEffect(marionLifeSettings.load());
  await runCauseEffect(marionLifeOutbox.load());
  const lifeClient = marionLifeClient(MARION_LIFE_ENDPOINT);
  const marionLife = new MarionLifeService({
    key: {
      get: () => marionLifeKey.get(),
      set: (key) => marionLifeKey.set(key),
    },
    settings: marionLifeSettings,
    outbox: marionLifeOutbox,
    client: lifeClient,
    servers: service,
    heartbeat: NO_HEARTBEAT_RECEIVER,
    counts: () => ({
      appVersion: app.getVersion(),
      agents: service.listAgents().length,
      workingAgents: service.workingAgents().length,
    }),
    changed: (state) => {
      broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.marionLife.changed, state);
    },
  });
  marionLife.start();
  teardown.push(TEARDOWN_ORDER.marionLife, "Marion Life", () => marionLife.dispose());
  service.on("agentDeleting", (snapshot) => {
    void Effect.runPromise(marionLife.recordDeletedAgent(snapshot, "sidebar"));
  });
  service.on("agentDeleting", (snapshot) => {
    void Effect.runPromise(linuxComputers.agentDeleted(snapshot.agent.id, snapshot.agent.name));
  });
  service.on("agentDeleted", (agentId) => {
    void Effect.runPromise(gmail.agentDeleted(agentId).pipe(Effect.catch(gmailAccessKept)));
  });
  const claudeTurnStarts = new Map<string, number>();
  service.on("event", (event) => {
    if (event.type === "turn-started") {
      claudeTurnStarts.set(event.turnId, Date.now());
      return;
    }
    if (event.type !== "turn-completed" || event.continues) return;
    const startedAt = claudeTurnStarts.get(event.turnId) ?? Date.now();
    claudeTurnStarts.delete(event.turnId);
    const agent = service.listAgents().find((candidate) => candidate.id === event.agentId);
    if (agent?.provider !== "claude") return;
    const status = event.status === "completed" ? "completed" : event.status === "failed" ? "failed" : "stopped";
    void Effect.runPromise(
      marionLife.recordSession({
        id: `chat:${agent.id}:${event.turnId}`,
        kind: "subscription_bot",
        request: "",
        title: agent.name,
        reply: service.turnAnswerText(agent.id, event.turnId, event.threadId),
        status,
        error: status === "completed" ? null : event.status,
        startedAt,
        endedAt: Date.now(),
        model: agent.model,
        modelLabel: null,
        effort: agent.reasoningEffort,
        agentId: agent.id,
        agentName: agent.name,
        agentJob: agent.title,
        chatId: `${agent.id}:${agent.threadId}`,
        folder: null,
        role: null,
        agent: null,
        groupId: null,
      }),
    );
  });
  const stripeCrmKey = new VoiceApiKeyStore({
    path: join(app.getPath("userData"), "crm-stripe-key.json"),
    cipher: secretCipher,
  });
  await runCauseEffect(stripeCrmKey.load());
  const crm = await Effect.runPromise(
    createCrm({
      database: store.database,
      changed: () => service.notifyCrmChanged(),
      settings: crmSettingsStore(crmPreference),
      sources: {
        keys: {
          get: () => stripeCrmKey.get(),
          set: (_kind, key) =>
            stripeCrmKey.set(key).pipe(
              Effect.mapError(
                (failure) =>
                  new CrmError({
                    code: "refused",
                    message:
                      failure.cause instanceof Error &&
                      failure.cause.message === sourceText("error.app.secretStorageUnavailable")
                        ? failure.cause.message
                        : sourceText("error.crm.sourceKeySaveFailed"),
                  }),
              ),
            ),
        },
        adapters: [
          stripeSource({
            fetch: (input, init) => net.fetch(input.href, init),
            ...(app.isPackaged || !process.env.MARION_DEV_STRIPE_API_BASE
              ? {}
              : { apiBase: process.env.MARION_DEV_STRIPE_API_BASE }),
          }),
        ],
      },
    }),
  );
  crmHandle = crm;
  teardown.push(TEARDOWN_ORDER.crm, "the CRM", () => {
    crmHandle = null;
    return Effect.runPromise(crm.close());
  });
  service.on("event", (event) => {
    if (routineFlowNoticeEvent(event)) Effect.runFork(routineFlowRuntime.notice(event));
    if (workflowNoticeEvent(event)) Effect.runFork(workflowRuntime.notice(event));
  });
  const routineFeed = new RoutineFeedServer({
    path: join(app.getPath("userData"), ROUTINE_FEED_FILE),
    cipher: secretCipher,
    document: localRoutineFeedDocument(service, language.translate),
  });
  await Effect.runPromise(routineFeed.start());
  teardown.push(TEARDOWN_ORDER.routineFeed, "the routine feed", () => Effect.runPromise(routineFeed.stop()));
  performance.mark("marion:services.routines");
  githubConnector.onAgentAccessChanged(() => {
    void runCauseEffect(service.notifyGitHubConnectorChanged()).catch((error) =>
      logger.warn("Provider tools did not refresh.", toLogValue(error)),
    );
  });
  service.setComputerUseCapability(computerUseCapability(cuaDriver.lastState));
  cuaDriver.onStateChanged((state) => service.setComputerUseCapability(computerUseCapability(state)));
  cuaDriver.onMcpServerChanged(() => {
    void runCauseEffect(service.notifyComputerUseChanged()).catch((error) =>
      logger.warn("Provider tools did not refresh.", toLogValue(error)),
    );
  });
  const startComputerUseHighlight = () => {
    if (drawsComputerUseHighlight && cuaDriver.mcpServerForProviders()) computerUseHighlight.start();
  };
  cuaDriver.onMcpServerChanged(() => {
    if (cuaDriver.mcpServerForProviders()) {
      startComputerUseHighlight();
    } else {
      computerUseHighlight.stop();
      void Effect.runPromise(computerUseReads.close());
    }
  });
  const computerUseWarmUp = Effect.runFork(
    cuaDriver.warmUp().pipe(
      Effect.tap(() => Effect.sync(startComputerUseHighlight)),
      Effect.exit,
    ),
  );
  service.on("event", (event) => {
    if (event.type === "turn-started") startComputerUseHighlight();
    if (event.type === "turn-completed" && !event.continues) computerUseDisplayAwake.turnEnded();
  });
  if (!setupState.completed || service.enabledMcpServers().length > 0)
    Effect.runFork(providerRuntimes.ensureToolRuntimes());
  performance.mark("marion:services.messaging");
  await runCauseEffect(sidebarLayout.reconcileAgents(service.sidebarChatIds()));
  libraryFolders.onChanged(() => service.notifyLibraryFoldersChanged());
  workflowFolders.onChanged(() => service.notifyWorkflowFoldersChanged());
  await runCauseEffect(libraryFolders.reconcileAgents(new Set(service.listAgents().map((agent) => agent.id))));
  await runCauseEffect(
    libraryFolders.reconcileFiles(new Set(mailbox.listStoredFiles().map((stored) => stored.attachment.id))),
  );

  const trackSystemCliVersionsOnly = createSystemCliTracker({
    runtimes: providerRuntimes,
    providerUse,
    agentProviders: () =>
      new Set(service.listAgents().map((agent) => (isKeyOnlyProvider(agent.provider) ? "pi" : agent.provider))),
    hosted: false,
    server: runsAsServer(),
  });
  const trackSystemCliVersions = (status: AgentStatus): void => {
    trackSystemCliVersionsOnly(status);
    hermesInstaller.setProvider(status.providers?.find((provider) => provider.id === "hermes"));
  };
  trackSystemCliVersions(service.getStatus());
  service.on("event", (event) => {
    if (event.type === "status") trackSystemCliVersions(event.status);
  });
  providerRuntimes.on("status", forwardProviderRuntimeStatus);
  if (diskRestoring()) {
    updateCheckWait = Effect.runFork(
      diskRestoreEnded.pipe(Effect.andThen(Effect.sync(() => providerRuntimes.startUpdateChecks()))),
    );
  } else {
    providerRuntimes.startUpdateChecks();
  }
  providerRuntimes.on("ready", (runtime) => {
    if (isManagedToolRuntime(runtime)) Effect.runFork(service.refreshAllAgentRuntimes("after-background-work"));
  });
  service.on("event", (event) => {
    if (event.type === "agents-changed") storageUsage.invalidate();
  });
  approvalAutomation.subscribe(() => service.notifyAgentsChanged());
  fullAccess.subscribe(() => service.notifyOwnerFullAccessChanged());
  const skills = new SkillMarketplaceService(
    () => service.listAgents(),
    (agentId) =>
      service
        .refreshAgentRuntime(agentId)
        .pipe(Effect.ensuring(Effect.sync(() => service.notifySkillsChanged(agentId)))),
    new LocalSkillLibrary(
      join(app.getPath("userData"), "local-skills"),
      () => service.listAgents(),
      (skillId) => {
        if (universalTeam.skillIds().includes(skillId)) universalSkillSync.request();
      },
    ),
    githubSkillSource((url, init) => fetch(url, init)),
  );
  const universalSkillSync = new UniversalSkillSync({
    skills,
    agentIds: () => service.listAgents().map((agent) => agent.id),
    universalSkillIds: () => universalTeam.skillIds(),
  });
  universalTeam.onSkills(() => universalSkillSync.request());
  service.on("event", (event) => {
    if (event.type === "agents-changed") universalSkillSync.agentsChanged();
  });
  universalSkillSync.agentsChanged();
  const teamStore = new TeamStore(
    join(app.getPath("userData"), TEAM_STORE_FILE),
    join(app.getPath("userData"), LEGACY_TEAM_STORE_FILE),
  );
  await runCauseEffect(teamStore.initialize());
  const person = new LocalPerson({
    agents: service,
    owner: () => ownerProfile.get(),
  });
  performance.mark("marion:services.team");
  const machineAlertStore = new MachineAlertPreferenceStore(
    join(app.getPath("userData"), MACHINE_ALERTS_PREFERENCE_FILE),
  );
  await runCauseEffect(machineAlertStore.load());
  const machineMetrics = new MachineMetricsSampler(storageSources.roots.data);
  const machineAlertMetrics = new MachineMetricsSampler(storageSources.roots.data);
  const machineAlerts = new MachineAlertMonitor({
    read: () => machineAlertMetrics.read(),
    display: () => machineMetrics.read(),
    store: machineAlertStore,
    members: () => (teamStore.configured ? teamStore.listMembers() : []),
    onError: (message, error) => logger.warn(message, toLogValue(error)),
  });
  teardown.push(TEARDOWN_ORDER.machineAlerts, "the machine alert check", () => machineAlerts.close());
  const webhookRelayPreference = webhookRelayPreferenceStore(
    join(app.getPath("userData"), WEBHOOK_RELAY_SETTINGS_FILE),
  );
  await runCauseEffect(webhookRelayPreference.load());
  const webhookRelayToken = new VoiceApiKeyStore({
    path: join(app.getPath("userData"), WEBHOOK_RELAY_TOKEN_FILE),
    cipher: secretCipher,
  });
  await runCauseEffect(webhookRelayToken.load());
  const webhookRelay = new WebhookRelayClient({
    receive: (delivery) => events.receive(delivery),
    changed: (status) => {
      broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.webhookRelay.changed, status);
    },
  });
  teardown.push(TEARDOWN_ORDER.webhookRelay, "the webhook relay", () => Effect.runPromise(webhookRelay.dispose()));
  const webhookPrincipal = (): string | null => (webhookRelay.configured() ? LOCAL_OWNER_ID : null);
  const events = new HostEventsService({
    routines: service.routineRecords,
    agentKeys: hostAgentWebhookKeys(
      agentApiKeys,
      (agentId) => store.list().find((agent) => agent.id === agentId)?.name,
    ),
    workflows: {
      receive: (delivery) => workflowRuntime.receiveWebhook(delivery),
      changed: (workflowId) => service.notifyWorkflowsChanged(workflowId),
    },
    cipher: secretCipher,
    relay: webhookRelay,
    accountPrincipal: webhookPrincipal,
  });
  const eventsRuntime = new HostEventsRuntime(events);
  const webhookRelaySettings = new WebhookRelaySettings({
    preference: webhookRelayPreference,
    token: webhookRelayToken,
    client: webhookRelay,
    changed: () => {
      eventsRuntime.setAccountPrincipal(webhookPrincipal());
      eventsRuntime.syncRoutes({ all: true });
    },
  });
  webhookRelaySettings.start();
  const fetchPhoneResource = (url: string, range: string | null) =>
    session.defaultSession.fetch(url, range === null ? {} : { headers: { Range: range } });
  const phone = await createPhoneServices({
    userDataDirectory: app.getPath("userData"),
    rendererDirectory: resolve(__dirname, "../renderer"),
    isPackaged: app.isPackaged,
    cipher: secretCipher,
    iconFile: resolveAppIconPath({
      variant: "production",
      platform: process.platform,
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      sourceRoot: resolve(__dirname, "../.."),
    }),
    invoke: invokeFromPhone,
    fetchResource: fetchPhoneResource,
    agentService: () => service,
    localPerson: () => person,
    marionCode: () => marionCodeForBuilders,
    changed: (status) => {
      for (const window of BrowserWindow.getAllWindows())
        sendToDesktopRenderer(window, IPC_ENDPOINTS.phoneAccess.changed, status);
    },
  });
  const phoneAccess = phone.access;
  const phoneServer = phone.server;
  const remoteInstaller = new RemoteInstaller({
    resourcesPath: (app.isPackaged ? undefined : process.env.MARION_DEV_APP_RESOURCES) ?? process.resourcesPath,
    cacheDirectory: join(app.getPath("userData"), "computers"),
  });
  const openedFilesFolder = join(app.getPath("temp"), "marion-opened-files");
  const computers = new ComputersService({
    path: join(app.getPath("userData"), COMPUTERS_FILE),
    openedFilesPath: openedFilesFolder,
    outboxPath: join(app.getPath("userData"), OUTBOX_FILE),
    macStepsPath: join(app.getPath("userData"), MAC_STEPS_FOLDER),
    sharedSettingsPath: join(app.getPath("userData"), SHARED_SETTINGS_FILE),
    settingsHere: (channel, payload) =>
      new Promise((done, failed) =>
        invokeFromPhone(channel, payload, {
          done: (value) =>
            isPhoneValue(value) ? done(value) : failed(new Error("A setting has a form that is not known.")),
          failed,
        }),
      ),
    sendHere: (payload) =>
      runCauseEffect(
        service.sendMessage(agentRequest(parseSendMessage)(payload).payload, person.conversationSender()),
      ).then(() => null),
    openPage: openLink,
    prepare: (host, copying) => remoteInstaller.install(host, copying),
    changed: (overview) =>
      broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.computers.changed, overview),
    forwarded: (event) => broadcastToRenderers(BrowserWindow.getAllWindows(), IPC_ENDPOINTS.computers.forwarded, event),
  });
  const accountsOf = (provider: "claude" | "codex") =>
    providerAccounts.list(provider).map((account) => providerAccounts.home(account));
  const moveStation = new MoveStation({
    home: () => ({
      userData: app.getPath("userData"),
      marionRoot: dirname(store.sharedRoot),
      claudeHomes: [claudeConfigDirectory(), ...accountsOf("claude")],
      codexHomes: [codexHomeDirectory(), ...accountsOf("codex")],
    }),
    service: {
      holdAgentForMove: (agentId) => service.holdAgentForMove(agentId),
      holdAgentForCopy: (agentId) => service.holdAgentForCopy(agentId),
      flushMovedAgent: () => service.flushMovedAgent(),
      movedAgentSettled: (agentId) => service.movedAgentSettled(agentId),
      keepAgentStillForMove: (agentId) => service.keepAgentStillForMove(agentId),
      releaseAgentFromMove: (agentId) => service.releaseAgentFromMove(agentId),
      agentMoveFingerprint: (agentId) => service.agentMoveFingerprint(agentId),
      agentMoveMark: (agentId) => service.agentMoveMark(agentId),
      packAgentForMove: (agentId, packPath) => service.packAgentForMove(agentId, packPath),
      checkMovedAgent: (agentId, packPath, paths, restored) =>
        service.checkMovedAgent(agentId, packPath, paths, restored),
      adoptMovedLearning: (agentId, packPath) => service.adoptMovedLearning(agentId, packPath),
      adoptMovedAgent: (input) => service.adoptMovedAgent(input),
      removeMovedAgent: (agentId, packPath) => runCauseEffect(service.removeMovedAgent(agentId, packPath)),
      listAgents: () => service.listAgents(),
      channelPlaces: (agentId) => service.channels.placesOf(agentId),
      rejoinChannel: ({ channelId, lead }, agentId) => service.channels.rejoinMember(channelId, agentId, lead),
    },
    connection: () => store.database.connection,
    providerHome: (provider, accountId) => {
      const account = accountId === null ? null : providerAccounts.get(provider, accountId);
      if (account) return providerAccounts.home(account);
      return provider === "claude" ? claudeConfigDirectory() : codexHomeDirectory();
    },
    hasAccount: (accountId) =>
      accountId === DEFAULT_PROVIDER_ACCOUNT_ID || providerAccounts.list().some((account) => account.id === accountId),
    hasBrowserProfile: (profileId) => agentBrowserProfiles?.list().profiles.some(({ id }) => id === profileId) ?? false,
    belongings: (agentId) => readBelongings(agentId, agentApiKeys, approvalAutomation),
    giveBelongings: (agent, belongings) => giveBelongings(agent, belongings, agentApiKeys, approvalAutomation),
    changed: () => computers.stationChanged(),
  });
  await moveStation.load();
  store.refuseMovedAgents((agentId) => moveStation.livesElsewhere(agentId), runsAsServer());
  computers.useStation(moveStation);
  void computers
    .start()
    .catch((error: unknown) => logger.warn("The list of other computers could not be read.", toLogValue(error)));
  const wakeComputers = () => computers.wakeAll();
  powerMonitor.on("resume", wakeComputers);
  teardown.push(TEARDOWN_ORDER.computers, "the links to other computers", () => {
    powerMonitor.off("resume", wakeComputers);
    return computers.stop();
  });
  const macStepAsks = runsAsServer()
    ? new MacStepAsks({
        path: join(app.getPath("userData"), MAC_STEP_ASKS_FILE),
        chatOpen: (agentId, threadId) => service.isChatOpen(agentId, threadId),
        deliver: (answer) => runCauseEffect(service.deliverMacStepAnswer(answer)),
        changed: () => linkServer?.macStepsChanged(),
      })
    : null;
  if (macStepAsks) {
    await macStepAsks.load();
    setMacStepHost(macStepAsks);
    const closing = (work: Promise<void>) =>
      void work.catch((error: unknown) =>
        logger.warn("A request for a step on the Mac could not be closed.", toLogValue(error)),
      );
    service.on("chatStopped", (agentId, threadId) => closing(macStepAsks.closeChat(agentId, threadId)));
    service.on("event", (event) => {
      if (event.type === "agents-changed" || event.type === "agent-tasks-changed") closing(macStepAsks.closeEnded());
    });
  }
  const linkServer: LinkServer | null = macStepAsks
    ? new LinkServer({
        userDataDirectory: app.getPath("userData"),
        rendererDirectory: resolve(__dirname, "../renderer"),
        appVersion: app.getVersion(),
        invoke: invokeFromOwnComputer,
        fetchResource: fetchPhoneResource,
        resync: phone.resync,
        phoneAccess,
        move: () => moveChannel(localStation(moveStation)),
        file: linkedFileChannel(service, mailbox),
        macStep: macStepChannel(macStepAsks),
        working: () => service.workBeforeRestart().length > 0 || workflowRuntime.working(),
      })
    : null;
  openOnMac = (url) => linkServer?.openPage(url);
  setRendererMirror((window, channel, args) => {
    linkServer?.broadcast(channel, args);
    computers.settingsChangedHere(channel);
    if (phoneServer.port === null) return;
    if (window && window !== windows.getMainWindow()) return;
    phoneServer.broadcast(channel, args);
  });
  await linkServer?.start();
  void runCauseEffect(phoneAccess.start()).catch((error: unknown) =>
    logger.warn("Phone access did not start.", toLogValue(error)),
  );
  teardown.push(TEARDOWN_ORDER.phoneAccess, "phone access", async () => {
    setRendererMirror(null);
    setMacStepHost(null);
    await linkServer?.stop();
    await runCauseEffect(phoneAccess.dispose());
  });
  const marionCodeHome = marionCodeDevHome(app.isPackaged, process.env);
  if (marionCodeHome !== null) logger.info("Marion Code uses the home folder from the development setting.");
  const marionCode = new MarionCodeService({
    dataDir: join(app.getPath("userData"), "marion-code"),
    serverEntryPath: resolveMarionCodeServerEntry({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      sourceRoot: resolve(__dirname, "../.."),
    }),
    spawner: spawnElectronMarionCodeServer,
    loopbackPorts: marionCodePorts,
    rendererOrigin: developmentOrigin(developmentUrl),
    launchPath: () =>
      marionCodeHome === null ? Effect.runPromise(agentLaunchPath()) : Promise.resolve(marionCodeHome.searchPath),
    providerExecutable: (runtime) =>
      marionCodeHome === null ? providerRuntimes.executablePath(runtime) : marionCodeHome.executable(runtime),
    providerCommandLinked: (runtime) => !marionCodeSwitchedOff().some((provider) => provider === runtime),
    geminiHome: marionCodeHome === null ? antigravityGeminiHome(process.env) : undefined,
    environment: () => ({
      ...githubConnector.agentEnvironment(),
      ...marionCodeHome?.environment,
      ...marionCodeProviderSwitchEnvironment(marionCodeSwitchedOff()),
    }),
    defaultRuntimeMode: () => (fullAccess.enabled() ? "full-access" : "auto"),
    changed: (status) => {
      rememberMarionCodeOrigin(status);
      if (status.state === "ready") {
        builderProviderInstances.reset();
        selfBuildSessions.ready();
        syncMarionCodeSettings();
      }
      if (status.state === "ready" && status.url !== null) {
        void removeStaleMarionCodeCookies(session.defaultSession, status.url).catch((error: unknown) =>
          logger.warn("Could not remove old Marion Code sign-in cookies.", toLogValue(error)),
        );
      }
      for (const window of BrowserWindow.getAllWindows())
        sendToDesktopRenderer(window, IPC_ENDPOINTS.marionCode.changed, status);
      phone.marionCodeChanged(status);
    },
  });
  marionCodeForBuilders = marionCode;
  providerRuntimes.on("ready", () => Effect.runFork(marionCode.refreshProviderCommands()));
  providerRuntimes.on("status", () => Effect.runFork(marionCode.refreshProviderCommands()));
  const accessChanges = Semaphore.makeUnsafe(1);
  const syncMarionCode = Effect.gen(function* () {
    if ((yield* marionCode.connection()) === null) return;
    yield* accessChanges.withPermit(
      Effect.suspend(() =>
        Effect.all(
          [
            coderRelay.syncRuntimeMode(marionCodeClient),
            marionCodeClient
              .setDefaultRuntimeMode(fullAccess.enabled() ? "full-access" : "auto")
              .pipe(
                Effect.catch((failure) =>
                  Effect.sync(() =>
                    logger.warn("Could not update default Marion Code access.", { detail: failure.detail }),
                  ),
                ),
              ),
          ],
          { concurrency: 2, discard: true },
        ),
      ),
    );
    yield* marionCode.refreshProviderCommands();
    yield* sendMarionCodeProviderSwitches(marionCodeClient, marionCodeSwitchedOff());
  }).pipe(
    Effect.catch((failure) =>
      Effect.sync(() =>
        logger.warn("Marion Code did not take the access mode and provider switches.", { detail: failure.detail }),
      ),
    ),
  );
  syncMarionCodeSettings = () => {
    Effect.runFork(syncMarionCode);
  };
  fullAccess.subscribe(() => syncMarionCodeSettings());
  teardown.push(TEARDOWN_ORDER.marionCode, "Marion Code", async () => {
    await runCauseEffect(marionCode.dispose());
  });
  teardown.push(TEARDOWN_ORDER.hostEvents, "the event service", async () => {
    await Effect.runPromise(eventsRuntime.stop());
  });
  performance.mark("marion:services.hosted");
  const agentAdminSettings = createAgentAdminSettings({ agents: service, approvalAutomation });
  const agentHostSettings = createAgentHostSettings({ agents: service, busyMessageMode, agentDefaults });
  const agentDefaultsSettings = createAgentDefaultsSettings({ agents: service, agentDefaults, busyMessageMode });
  const agentFolders = createAgentFolders({ service, userDataPath: app.getPath("userData") });
  const channelFolders = createChannelFolders({
    service,
    userDataPath: app.getPath("userData"),
    browse: agentFolders.browse,
  });
  const agentInstructions = createAgentInstructionsFiles(service);
  const browserProfiles = createBrowserProfileService({
    store: browserProfileStore,
    proxies: browserProxyStore,
    cipher: browserProxyCipher,
    agents: service,
    browser,
    memberName: (memberId) => {
      const member = teamStore.getMember(memberId);
      return member ? (member.name ?? member.username) : null;
    },
    onChanged: () => service.notifyBrowserProfilesChanged(),
  });
  browserProxyStatusChanged = () => service.notifyBrowserProfilesChanged();
  agentBrowserProfiles = browserProfiles;
  const customProviderChanges = createCustomProviderChanges({
    service,
    customProviders,
    providerRuntimes,
    refreshModelReasoning: () => modelReasoning.refresh().pipe(Effect.map(({ changed }) => changed)),
  });
  modelReasoningWait = Effect.runFork(
    Effect.gen(function* () {
      yield* customProviderChanges.refreshModels().pipe(Effect.ignore);
      for (const wait of MODEL_REASONING_RETRY_WAITS_MS) {
        yield* Effect.sleep(wait);
        const { changed, unreachable } = yield* modelReasoning.refresh();
        if (changed) yield* service.reloadCustomProviderConfig("opencode").pipe(Effect.ignore);
        if (!unreachable) return;
      }
    }),
  );
  const customAgentChanges = createCustomAgentChanges({ service, customAgents });
  const acpRegistry = createAcpRegistry({
    directory: app.getPath("userData"),
    customAgentChanges,
    withRuntimeRemoval: (ids, operation) =>
      service
        .withCustomAgentRuntimeRemoval(ids, () =>
          operation.pipe(
            Effect.mapError(
              (failure) => new AgentLifecycleFailed({ operation: "removeCustomAgentRuntime", cause: failure.cause }),
            ),
          ),
        )
        .pipe(toProviderRuntimeFailure),
  });
  teardown.push(TEARDOWN_ORDER.providerRuntimes - 1, "ACP registry installations", () =>
    runCauseEffect(acpRegistry.close()),
  );
  const agentImport = new AgentImportService(
    service,
    {
      library: () => skills.requireLocalLibrary(),
      installLocal: (input) => skills.installLocal(input),
    },
    () => person.channelActor(),
    () => serverTimezone.effective(),
    join(app.getPath("userData"), "agent-import-uploads"),
  );
  const hermesImport = new HermesImportService(
    {
      listAgents: () => service.listAgents(),
      createAgentProfile: (input) => service.createAgentProfile(input),
      updateAgent: (input) => service.updateAgent(input),
      deleteAgent: (agentId) => service.deleteAgent(agentId),
      createRoutine: (input, options) => service.createRoutine(input, options),
      listRoutines: (agentId) => service.listRoutines(agentId),
      createMemory: (input) => service.createMemory(input),
      listMemories: (agentId) => service.listMemories(agentId),
      memoryLimit: () => service.memoryLimit(),
      initializeMemorySelection: (agentId) => service.initializeMemorySelection(agentId),
      listMcpServers: () => service.listMcpServers(),
      saveMcpServer: (config) => service.saveMcpServer({ config }),
    },
    { library: () => skills.requireLocalLibrary(), installLocal: (input) => skills.installLocal(input) },
    join(app.getPath("userData"), HERMES_IMPORT_LINKS_FILE),
    () => serverTimezone.effective(),
  );
  const marionImportLedger = new MarionImportLedger(join(app.getPath("userData"), MARION_IMPORT_LEDGER_FILE));
  await runCauseEffect(marionImportLedger.load());
  const marionImportDependencies: MarionImportTargetDependencies = {
    agents: {
      listAgents: () => service.listAgents(),
      listMemories: (agentId) => service.listMemories(agentId),
      listRoutines: (agentId) => service.listRoutines(agentId),
      createAgentProfile: (input) => service.createAgentProfile(input),
      updateAgent: (input) => service.updateAgent(input),
      createMemory: (input) => service.createMemory(input),
      updateMemory: (input) => service.updateMemory(input),
      createRoutine: (input, options) => service.createRoutine(input, options),
      updateRoutine: (input, options) => service.updateRoutine(input, options),
      setModelDefaults: (change) => service.setModelDefaults(change),
    },
    instructions: agentInstructions,
    skills: { library: () => skills.requireLocalLibrary(), installLocal: skills.installLocal.bind(skills) },
    universal: universalTeam,
    pinAgent: (agentId) =>
      sidebarPins.snapshot(OWNER_PIN_KEY).items.some((pin) => pin.kind === "agent" && pin.id === agentId)
        ? Effect.void
        : sidebarPins.set(OWNER_PIN_KEY, [
            ...sidebarPins.snapshot(OWNER_PIN_KEY).items,
            { kind: "agent", id: agentId },
          ]),
  };
  const marionImport = new MarionImportService({
    targets: createMarionImportTargets(marionImportDependencies),
    ledger: marionImportLedger,
    localIds: () => marionImportLocalIds(marionImportDependencies),
    timezone: () => serverTimezone.effective(),
    reportDirectory: join(app.getPath("userData"), MARION_IMPORT_REPORT_DIRECTORY),
  });
  const billingStore = new BillingStore(join(app.getPath("userData"), BILLING_FILE));
  await runCauseEffect(billingStore.load());
  const billingKeys = new GatewayCredentialStore(join(app.getPath("userData"), BILLING_KEY_FILE), secretCipher);
  await billingKeys.load();
  const billing = new BillingService({
    store: billingStore,
    home: homedir(),
    searchPath: () => Effect.runPromise(loginSearchPath()),
    fetch: (url, init) => net.fetch(url, init),
    accountPlan: (provider) => service.getProviderAccountKind(provider === "chatgpt" ? "codex" : "antigravity"),
    mail: { accounts: () => gmail.status().accounts, search: gmail.search },
    life: {
      isOn: () => marionLife.state().enabled,
      read: () => lifeClient.callTool(marionLifeKey.get() ?? "", MARION_LIFE_BILLING_TOOL, {}),
    },
    keys: {
      get: (provider) => billingKeys.get(provider)?.key ?? null,
      set: (provider, key) => (key === null ? billingKeys.clear(provider) : billingKeys.set(provider, { key })),
    },
    machineUse: (sinceDay, untilDay) =>
      Effect.runPromise(
        marionCodeClient.usageSummary(
          { sinceDay, untilDay, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone },
          "start",
        ),
      ),
  });
  billingToolHost = {
    allows: (agentId) => billing.isAgentAllowed(agentId),
    allow: (agentId) => billing.allowAgent(agentId),
    read: () => billing.overview(true),
  };
  teardown.push(TEARDOWN_ORDER.agentLog, "the billing commands", () => {
    billingToolHost = null;
    billing.dispose();
  });
  const marionStats = new MarionStatsService({
    store: new MarionStatsStore({
      database: store.database,
      prices: () => store.database.usage.priceSources(),
      assumedBilling: () => store.database.usage.assumedBilling(),
    }),
    agents: () =>
      Effect.sync(() =>
        service.listAgents().map((agent) => ({
          id: agent.id,
          name: agent.name,
          title: agent.title,
          avatar: {
            shape: agent.avatarShape ?? null,
            color: agent.avatarColor ?? null,
            stemColor: agent.avatarStemColor ?? null,
            glow: agent.avatarGlow !== false,
          },
        })),
      ),
    linkedAgentId: (sourceId) => marionImportLedger.entries()[marionLedgerKey("agent", sourceId)]?.localId ?? null,
    avatarColor: (color) => (color ? mappedColor(color) : null),
    downloadsDirectory: () => app.getPath("downloads"),
  });
  const instanceTransfer = new InstanceTransferService({
    agents: service,
    skills: { library: () => skills.requireLocalLibrary(), installLocal: (input) => skills.installLocal(input) },
    sharedRoot: store.sharedRoot,
    channelActor: () => person.channelActor(),
    webhookRoutines: {
      list: (owner) => events.listRoutines({ owner }),
      save: (input) => events.saveRoutine(input),
    },
    preferences: {
      notificationLevel: (agentId) => agentNotificationLevels.levels(OWNER_NOTIFICATION_KEY).get(agentId) ?? null,
      setNotificationLevel: (agentId, level) => agentNotificationLevels.set(OWNER_NOTIFICATION_KEY, { agentId, level }),
      pinned: (agentId) =>
        sidebarPins.snapshot(OWNER_PIN_KEY).items.some((pin) => pin.kind === "agent" && pin.id === agentId),
      pin: (agentId) =>
        sidebarPins.set(OWNER_PIN_KEY, [...sidebarPins.snapshot(OWNER_PIN_KEY).items, { kind: "agent", id: agentId }]),
      autoApproves: (agentId) => approvalAutomation.savedAutoApproves(agentId),
      setAutoApprove: (agentId, autoApprove) => approvalAutomation.set({ agentId, autoApprove }),
      apiKeyNames: (agentId) =>
        agentApiKeys
          .list(agentId)
          .pipe(Effect.map((keys) => keys.filter((key) => key.source !== "vault").map((key) => key.name))),
    },
    ownerMemberId: () => (teamStore.configured ? teamStore.getOwnerMemberId() : null),
    memberPreferences: {
      read: () =>
        (teamStore.configured ? teamStore.memberAccounts() : [])
          .filter((member) => !member.owner)
          .map(({ memberId, accountId }) => ({
            accountId,
            server: agentNotificationLevels.serverLevel(memberId),
            agents: [...agentNotificationLevels.levels(memberId)].map(([agentId, level]) => ({ agentId, level })),
            pins: sidebarPins.snapshot(memberId).items,
          })),
      apply: (preferences, owner) =>
        Effect.gen(function* () {
          const member = (teamStore.configured ? teamStore.memberAccounts() : []).find(
            (candidate) => candidate.accountId === preferences.accountId,
          );
          if (!member || (member.owner && !owner)) return false;
          const levelKey = member.owner ? OWNER_NOTIFICATION_KEY : member.memberId;
          const pinKey = member.owner ? OWNER_PIN_KEY : member.memberId;
          if (preferences.server !== null) yield* agentNotificationLevels.setServer(levelKey, preferences.server);
          for (const choice of preferences.agents) yield* agentNotificationLevels.set(levelKey, choice);
          const current = sidebarPins.snapshot(pinKey).items;
          const added = preferences.pins.filter(
            (pin) => !current.some((item) => item.kind === pin.kind && item.id === pin.id),
          );
          if (added.length > 0) yield* sidebarPins.set(pinKey, [...current, ...added]);
          return true;
        }),
    },
    sharedSkills: (() => {
      const library = Effect.try({ try: () => skills.requireLocalLibrary(), catch: (cause) => cause });
      return {
        list: () =>
          library.pipe(
            Effect.flatMap((local) => local.listWithUnreadable()),
            Effect.map(({ skills, unreadable }) => ({
              skills: skills.map(({ id, slug, name, version }) => ({ id, slug, name, version })),
              unreadable: unreadable.map(({ skillId }) => skillId),
            })),
          ),
        assigned: (agentIds: readonly string[]) =>
          Effect.forEach(agentIds, (agentId) =>
            skills.lockedSkillIds(agentId).pipe(Effect.orElseSucceed(() => [])),
          ).pipe(Effect.map((ids) => new Set(ids.flat()))),
        bundle: (id: string, version: number) => library.pipe(Effect.flatMap((local) => local.bundle(id, version))),
        add: (bytes: Uint8Array) => library.pipe(Effect.flatMap((local) => local.createFromBundle(bytes))),
      };
    })(),
    serverPreferences: {
      timezone: { get: () => serverTimezone.get().timezone, set: (timezone) => serverTimezone.set(timezone) },
      personality: { get: () => serverPersonality.get(), set: (personality) => serverPersonality.set(personality) },
      busyMessageMode: { get: () => busyMessageMode.get(), set: (mode) => busyMessageMode.set(mode) },
      agentDefaults: {
        get: () => agentDefaults.get(),
        set: (defaults) => {
          const previous = agentDefaults.get();
          return agentDefaults
            .set(defaults)
            .pipe(Effect.tap(() => Effect.sync(() => service.agentDefaultsChanged(previous))));
        },
      },
      memoryLimit: { get: () => agentMemoryLimit.get(), set: (limit) => agentMemoryLimit.set(limit) },
      memoryReview: { get: () => memoryReview.get(), set: (review) => memoryReview.set(review) },
      skillLearning: { get: () => skillLearning.get(), set: (mode) => skillLearning.set(mode) },
      promptCacheTtl: { get: () => promptCacheTtl.get().ttl, set: (ttl) => promptCacheTtl.set(ttl) },
      ownerNotificationLevel: {
        get: () => agentNotificationLevels.serverLevel(OWNER_NOTIFICATION_KEY),
        set: (level) => agentNotificationLevels.setServer(OWNER_NOTIFICATION_KEY, level),
      },
      browsingMemory: { get: () => browsingMemory.get(), set: (value) => browsingMemory.set(value) },
      claudeUserSetup: {
        get: () => claudeUserSetupSetting.get().enabled,
        set: (enabled) => claudeUserSetupSetting.set(enabled),
      },
      cacheExpiryCompaction: {
        get: () => cacheExpiryCompaction.get().enabled,
        set: (enabled) => cacheExpiryCompactionSetting.set(enabled),
      },
      claudeCompactWindow: {
        get: () => claudeCompactWindowSetting.get().tokens,
        set: (tokens) => claudeCompactWindowSetting.set(tokens),
      },
      machineAlerts: { get: () => machineAlerts.alerts(), set: (settings) => machineAlerts.setAlerts(settings) },
      modelVisibility: {
        get: () => modelVisibility.hiddenModels(),
        set: (models) => modelVisibility.replaceHidden(models),
      },
      turnLimits: {
        get: () => {
          const { turnLimit, agentTaskLimit } = hostTurnLimits.get();
          return { turnLimit, agentTaskLimit };
        },
        set: (limits) => hostTurnLimits.set(limits),
      },
    },
    appVersion: app.getVersion(),
    uploadDirectory: join(app.getPath("userData"), "instance-transfer-uploads"),
    timezone: () => serverTimezone.effective(),
    settings: {
      mcpServers: () => service.listMcpServers(),
      listedMcpServers: () => pluginCatalog.servers().filter((server) => server.transport === "http"),
      saveMcpServer: (config) => service.saveMcpServer({ config }),
      customProviders: () => customProviderChanges.list(),
      saveCustomProvider: (input) => customProviderChanges.save(input),
      customAgents: () => customAgentChanges.list(),
      providersOff: () => providerUse.off(),
      sidebar: () => sidebarLayout.getSnapshot(),
      mutateSidebar: (action) => sidebarLayout.mutate(action, service.sidebarChatIds()),
      routineFlowLinks: (agentId) => routineFlowRuntime.canvas(agentId).pipe(Effect.map((canvas) => canvas.links)),
      connectRoutineFlow: (input) => routineFlowRuntime.connect(input),
      routineFlowPositions: (agentId) =>
        routineFlowRuntime.canvas(agentId).pipe(Effect.map((canvas) => canvas.positions)),
      saveRoutineFlowPosition: (input) => routineFlowRuntime.savePosition(input),
      workflows: {
        workflows: () =>
          workflowRuntime.listWithGraphs().pipe(
            Effect.map((list) =>
              list.map(({ summary, graph, needsNewerApp }) => ({
                title: summary.title,
                graph,
                ...(needsNewerApp ? { needsNewerApp } : {}),
              })),
            ),
          ),
        createWorkflow: (input) => workflowRuntime.createCopy(input),
      },
      signedInProviders: () =>
        (service.getStatus().providers ?? [])
          .filter((provider) => provider.state === "available" && !provider.off)
          .map((provider) => provider.id),
    },
  });
  const localSignInPages = new LocalSignInPages(
    (provider) =>
      service.getStatus().providers?.some((row) => row.id === provider && row.connectionState === "connecting") ??
      false,
  );
  const mcpAccess: McpAccessControl = {
    revision: () => mcpAccessStore.revision(),
    get: (mcpServerId) => mcpAccessStore.get(mcpServerId),
    set: (change, existing) =>
      Effect.suspend(() => {
        const before = mcpAccessStore.get(change.mcpServerId).agents;
        return mcpAccessStore
          .set(change, existing)
          .pipe(
            Effect.andThen(
              sameMcpAgents(before, change.access.agents)
                ? Effect.void
                : service.refreshAllAgentRuntimes(
                    mcpAgentsOnlyAdded(before, change.access.agents) ? "after-background-work" : "now",
                  ),
            ),
          );
      }),
    remove: (mcpServerId) => mcpAccessStore.remove(mcpServerId),
  };
  const attachmentPreviews = new AttachmentPreviews(join(app.getPath("userData"), "attachment-previews"));
  performance.mark("marion:services.remote-desktop");
  const trace = new TraceFile({ directory: join(app.getPath("userData"), "logs") });
  teardown.push(TEARDOWN_ORDER.trace, "the trace file", () => Effect.runPromise(trace.close()));
  const resourceMonitor = new ResourceMonitor({
    userDataPath: app.getPath("userData"),
    server: runsAsServer(),
    trace,
    statementTimings,
    tabProcessIds: () => browser.tabProcessIds(),
    appWindowContents: () => BrowserWindow.getAllWindows().map((window) => window.webContents),
    turnRunning: () => service.earliestRunningTurnStartedAt() !== null,
    appPath: app.getAppPath(),
  });
  teardown.push(TEARDOWN_ORDER.resourceMonitor, "the resource monitor", () =>
    Effect.runPromise(resourceMonitor.close()),
  );
  service.on("event", (event) => resourceMonitor.observeAgentEvent(event));
  resourceMonitor.start(() => {});
  performance.mark("marion:services.plugin-catalog");
  criticalActionTargets = {
    agents: service,
    person,
    elsewhere: (computerId, channel, payload) => computers.call(computerId, channel, payload),
  };
  configureAttachmentProtocol({
    mailbox,
    agents: service,
    attachmentPreviews,
    otherComputers: async (url, headers) => (runsAsServer() ? null : computers.resource(url, headers)),
  });
  configureServerLogoProtocols({ teamStore });
  const voicePreferences = new VoicePreferenceStore(join(app.getPath("userData"), "voice-preference.json"), () => {
    const chosen = language.preference.language;
    return defaultVoiceSettings(chosen === DEFAULT_APP_LANGUAGE ? app.getLocale() : chosen);
  });
  await runCauseEffect(voicePreferences.load());
  const voiceApiKeys = new VoiceApiKeyStore({
    path: join(app.getPath("userData"), "voice-api-key.json"),
    cipher: secretCipher,
  });
  await runCauseEffect(voiceApiKeys.load());
  const groqVoiceKeys = new VoiceApiKeyStore({
    path: join(app.getPath("userData"), "groq-api-key.json"),
    cipher: secretCipher,
  });
  await runCauseEffect(groqVoiceKeys.load());
  const voiceModelFetch = (input: string | URL | Request, init?: RequestInit) =>
    net.fetch(input instanceof URL ? input.href : input, init);
  const voice = new VoiceTranscriptionService({
    resourcesRoot: app.isPackaged ? join(process.resourcesPath, "voice") : resolve(".marion-build/voice"),
    modelDirectories: {
      "parakeet-tdt-0.6b-v3": app.isPackaged
        ? join(app.getPath("userData"), "runtimes", PARAKEET_MODEL_DIRECTORY)
        : resolve(".marion-build/voice/model"),
      "parakeet-unified-en-0.6b": app.isPackaged
        ? join(app.getPath("userData"), "runtimes", PARAKEET_UNIFIED_MODEL_DIRECTORY)
        : resolve(".marion-build/voice", PARAKEET_UNIFIED_MODEL_DIRECTORY),
      "bark-3.0-plus": app.isPackaged
        ? join(app.getPath("userData"), "runtimes", BARK_PLUS_MODEL_DIRECTORY)
        : resolve(".marion-build/voice", BARK_PLUS_MODEL_DIRECTORY),
      "whisper-turbo": app.isPackaged
        ? join(app.getPath("userData"), "runtimes", WHISPER_TURBO_MODEL_DIRECTORY)
        : resolve(".marion-build/voice", WHISPER_TURBO_MODEL_DIRECTORY),
      "cohere-transcribe-03-2026": app.isPackaged
        ? join(app.getPath("userData"), "runtimes", COHERE_TRANSCRIBE_MODEL_DIRECTORY)
        : resolve(".marion-build/voice", COHERE_TRANSCRIBE_MODEL_DIRECTORY),
    },
    preferences: voicePreferences,
    apiKeys: { elevenlabs: voiceApiKeys, groq: groqVoiceKeys },
    spawnHost: spawnVoiceTranscriptionHost,
    openStreamSocket: openScribeSocket,
    modelFetch: voiceModelFetch,
  });
  if (app.isPackaged) {
    void Effect.runPromise(removeLegacyWhisperCache(join(app.getPath("userData"), "runtimes", "whisper"))).catch(
      (error) => logger.warn("Could not remove the old Whisper model cache.", toLogValue(error)),
    );
  }
  void Effect.runPromise(voice.removeRetiredModelFiles()).catch((error) =>
    logger.warn("Could not remove the old voice model files.", toLogValue(error)),
  );
  teardown.push(TEARDOWN_ORDER.voice, "voice transcription", () => Effect.runPromise(voice.shutdown()));
  voice.on("modelStatus", forwardVoiceModelStatus);
  voice.on("streamTranscript", forwardVoiceStreamTranscript);
  const speechPreferences = new SpeechPreferenceStore(join(app.getPath("userData"), "speech-preference.json"));
  await runCauseEffect(speechPreferences.load());
  const xaiSpeechKeys = new VoiceApiKeyStore({
    path: join(app.getPath("userData"), "xai-api-key.json"),
    cipher: secretCipher,
  });
  await runCauseEffect(xaiSpeechKeys.load());
  const speech = new VoiceSpeechService({
    resourcesRoot: app.isPackaged ? join(process.resourcesPath, "voice") : resolve(".marion-build/voice"),
    modelDirectory: app.isPackaged
      ? join(app.getPath("userData"), "runtimes", SUPERTONIC_MODEL_DIRECTORY)
      : resolve(".marion-build/voice", SUPERTONIC_MODEL_DIRECTORY),
    preferences: speechPreferences,
    spawnHost: spawnVoiceSpeechHost,
    apiKeys: { elevenlabs: voiceApiKeys, xai: xaiSpeechKeys },
    modelFetch: voiceModelFetch,
  });
  teardown.push(TEARDOWN_ORDER.speech, "speech", () => Effect.runPromise(speech.shutdown()));
  speech.on("modelStatus", forwardSpeechModelStatus);
  const voiceServerPreferences = createVoiceServerPreferenceStore(join(app.getPath("userData"), "voice-server.json"));
  await runCauseEffect(voiceServerPreferences.load());
  const voiceServerKeys = new VoiceApiKeyStore({
    path: join(app.getPath("userData"), "voice-server-key.json"),
    cipher: secretCipher,
  });
  await runCauseEffect(voiceServerKeys.load());
  const voiceServer = new VoiceServerService({ preferences: voiceServerPreferences, apiKeys: voiceServerKeys });
  voiceServer.on("settings", forwardVoiceServerSettings);
  const currentVersion = app.getVersion();
  const updateMetadataAvailable = app.isPackaged && existsSync(join(process.resourcesPath, "app-update.yml"));
  const updatesEnabled =
    app.isPackaged &&
    !isNixStoreInstall() &&
    supportsInstalledUpdates(process.platform) &&
    updateMetadataAvailable &&
    isValidSemver(currentVersion);
  if (app.isPackaged && updateMetadataAvailable && !isValidSemver(currentVersion)) {
    logger.warn(
      `Marion Agent updates are disabled because the application version is not valid SemVer: ${currentVersion}`,
    );
  }
  let updateAdapter: UpdateAdapter = createDisabledUpdateAdapter();
  let updaterEnabled = updatesEnabled;
  let updaterCacheDirectory: string | undefined;
  let appImagePath: string | undefined;
  if (updatesEnabled) {
    const realAdapter = await loadElectronUpdater();
    if (realAdapter) {
      updateAdapter = realAdapter;
      updaterCacheDirectory = electronUpdaterCacheDirectory();
      appImagePath = process.env.APPIMAGE?.trim() || undefined;
    } else {
      updaterEnabled = false;
    }
  }
  const updater = new UpdateService(updateAdapter, {
    currentVersion,
    enabled: updaterEnabled,
    autoDownload: updatePreference.autoDownload,
    beforeInstall: prepareForUpdateInstall,
    ...(app.isPackaged
      ? {
          checkSiblingInstances: () =>
            listSiblingMarionInstances({
              executablePath: app.getPath("exe"),
              currentPid: process.pid,
              platform: process.platform,
            }).pipe(
              Effect.tap((siblings) =>
                Effect.sync(() => {
                  if (siblings.length === 0) return;
                  const list = siblings.map(({ pid, uid }) => `pid ${pid} (uid ${uid})`).join(", ");
                  logger.warn(
                    `Marion Agent update install refused: other Marion Agent processes run from this application: ${list}`,
                  );
                }),
              ),
            ),
        }
      : {}),
    ...(typeof process.getuid === "function" ? { currentUid: process.getuid() } : {}),
    platform: process.platform,
    logDirectory: join(app.getPath("userData"), "logs", "update"),
    ...(process.platform === "darwin"
      ? {
          shipItDirectory: macShipItDirectory(),
          handoverPath: join(app.getPath("userData"), UPDATE_HANDOVER_FILE),
          installRecordPath: join(app.getPath("userData"), UPDATE_INSTALL_RECORD_FILE),
          notInstalledVersion: Effect.runSync(
            readNotInstalledUpdate(join(app.getPath("userData"), UPDATE_INSTALL_RECORD_FILE), app.getVersion()),
          ),
          appBundlePath: join(app.getPath("exe"), "..", "..", ".."),
          restartFromInstalledCopy: (bundlePath: string) =>
            restartFromInstalledCopy(app, bundlePath, currentVersion, relaunchArguments),
          ...(updaterEnabled
            ? {
                stageInstall: () =>
                  stageSquirrelUpdate(autoUpdater).pipe(
                    Effect.mapError(({ cause }) => new UpdateOperationFailure({ cause })),
                  ),
              }
            : {}),
        }
      : {}),
    appImagePath,
    updaterCacheDirectory,
  });
  const stopReleaseBuildWatcher = updaterEnabled
    ? startReleaseBuildWatcher({
        onChange: (build) => updater.setReleaseBuild(build),
        onCompleted: () =>
          void runCauseEffect(updater.checkForUpdates()).catch((error: unknown) => {
            logger.warn("The update check after a release build did not finish.", { error });
          }),
      })
    : null;
  teardown.push(TEARDOWN_ORDER.updater, "the update service", () => {
    stopReleaseBuildWatcher?.();
    return Effect.runPromise(updater.stop());
  });
  const agentInitialization = new AgentInitializationGate((rosterLoaded) =>
    Effect.gen(function* () {
      yield* service.initialize({
        heldRoutines: takeRoutineHold(routineHoldFile, (message) => logger.warn(message)),
        rosterLoaded: Effect.andThen(
          rosterLoaded,
          Effect.sync(() => moveStation.open()),
        ),
        beforeProviderStart: Fiber.join(computerUseWarmUp).pipe(Effect.asVoid),
      });
      yield* coderRelay
        .recoverInterrupted(({ agentId, recovery }) => service.recoverCoderRun(agentId, recovery))
        .pipe(
          Effect.catch((failure) =>
            Effect.sync(() =>
              logger.warn("Could not clear interrupted Builder checkpoints.", { error: failure.cause }),
            ),
          ),
        );
      coderRelay.watchThreads();
      coderRelay.waiting.start((entry) => service.wakeParkedCoder(entry, coderRelay));
      yield* eventsRuntime.start();
      yield* automation.sync();
      yield* routineFlowRuntime.sweep();
      yield* workflowRuntime.sweep();
      yield* Effect.sync(() => {
        moveStation.started();
        messagingGateways.start();
      });
    }),
  );
  const describeRestartReadiness = (): RestartReadiness =>
    checkRestartReadiness({
      agentWork: [...service.workBeforeRestart(), ...(workflowRuntime.working() ? ["routine-run"] : [])],
      hostBlockers: [],
      activeBrowserControls: browser.getControlState().sessions.length,
      activeFileTransfers: false,
      updaterBusy: !updater.getStatus().managedByHost && isUpdateBusyPhase(updater.getStatus().phase),
      initializationPending: !agentInitialization.succeeded,
    });
  const hostUpdateCoordinator = new HostUpdateCoordinator({
    uid: typeof process.getuid === "function" ? process.getuid() : 0,
    pid: process.pid,
    currentVersion,
    describeReadiness: describeRestartReadiness,
    setManagedByHost: (managed) => updater.setManagedByHost(managed),
    setHostState: (state) => updater.setHostState(state),
    onDiagnostic: (message) => logger.warn(message),
    checkHealth: () =>
      Effect.sync(() => {
        if (!agentInitialization.succeeded) return { ok: false, checks: ["initialization-not-ready"] };
        try {
          service.listAgents();
        } catch {
          return { ok: false, checks: ["agent-list-failed"] };
        }
        return { ok: true, checks: ["initialization-succeeded", "agent-list"] };
      }),
  });
  const requestedUpdate = new RequestedUpdate({
    updater,
    describeReadiness: describeRestartReadiness,
    preference: updatePreference,
    savePreference: (change) => writeUpdatePreference(updatePreferenceFile, change),
    log: (message) => logger.info(message),
  });
  requestedUpdate.on("preference", (preference) => {
    providerRuntimes.setAutoUpdateProviders(preference.autoUpdateProviders);
  });
  teardown.push(TEARDOWN_ORDER.requestedUpdate, "the requested update", () =>
    Effect.runPromise(requestedUpdate.dispose()),
  );
  const idleRestart = new IdleRestart({
    updater,
    describeReadiness: describeRestartReadiness,
    holdRoutines: () => service.holdRoutines(),
    releaseRoutines: () => service.releaseRoutines(),
    recordHold: (window) => {
      try {
        if (window) writeRoutineHold(routineHoldFile, window);
        else clearRoutineHold(routineHoldFile);
      } catch (error) {
        logger.warn("The routine hold could not be saved.", toLogValue(error));
      }
    },
    relaunch: () => {
      if (app.isPackaged) relaunchApp(app, relaunchArguments());
      app.quit();
    },
    log: (message) => logger.info(message),
  });
  teardown.push(TEARDOWN_ORDER.idleRestart, "the restart when idle", () => idleRestart.dispose());
  performance.mark("marion:services.updates");
  await runCauseEffect(hostUpdateCoordinator.tick());
  performance.mark("marion:services.host-update");
  hostUpdateCoordinator.start();
  teardown.push(TEARDOWN_ORDER.hostUpdateCoordinator, "the host update coordinator", () =>
    Effect.runPromise(hostUpdateCoordinator.stop()),
  );

  return {
    service,
    marionLife,
    linuxComputers,
    taskTeach: teach,
    pluginCatalog,
    workflows: workflowRuntime,
    workflowFiles,
    workflowGitHub,
    crm,
    providerRuntimes,
    providerCredentials,
    mcpOAuth,
    localSignInPages,
    githubConnector,
    linkAccount,
    onePasswordConnector,
    bitwardenConnector,
    gmail,
    passwordManagers,
    vault,
    mailbox,
    storageUsage,
    libraryFoldersService,
    workflowFoldersService,
    browser,
    browserPictureInPicture,
    detachedBrowserWindow,
    browserDock,
    updater,
    setupFile,
    updatePreferenceFile,
    approvalAutomation,
    fullAccess,
    agentAdminSettings,
    agentHostSettings,
    agentDefaultsSettings,
    agentFolders,
    channelFolders,
    agentInstructions,
    browserProfiles,
    language,
    logoColor,
    appearance,
    interfaceSize,
    notificationPreference,
    releaseReadyNotice,
    busyMessageMode,
    agentDefaults,
    modelDefaults,
    universalTeam,
    agentMemoryLimit: agentMemoryLimitSetting,
    memoryReview,
    skillLearning,
    browsingMemory,
    remoteChatContent,
    agentNotificationLevels,
    sidebarPins,
    mcpAccess,
    serverTimezone,
    hostTurnLimits,
    serverPersonality,
    promptCacheTtl,
    claudeUserSetup: claudeUserSetupSetting,
    cacheExpiryCompaction: cacheExpiryCompactionSetting,
    claudeCompactWindow: claudeCompactWindowSetting,
    geminiReserve: geminiReserveSetting,
    geminiBatchKey,
    providerEnvironment: providerEnvironmentSetting,
    modelVisibility,
    externalLinkPreference,
    externalLinks,
    openLink,
    appBehavior,
    agentInitialization,
    hostUpdateCoordinator,
    requestedUpdate,
    idleRestart,
    describeRestartReadiness,
    sidebarLayout,
    person,
    ownerProfile,
    skills,
    externalSessions,
    desktopSessionContinuer,
    desktopSessionOverrides,
    routineFeed,
    events,
    eventsRuntime,
    webhookPrincipal,
    webhookRelay,
    webhookRelaySettings,
    messagingGateways,
    phoneAccess,
    computers,
    marionCode,
    customProviders,
    customProviderChanges,
    customAgentChanges,
    acpRegistry,
    providerDetection,
    providerDetectionSettings,
    agentImport,
    hermesImport,
    marionImport,
    billing,
    marionStats,
    learningIpc: {
      overview: () => service.learningOverview(),
      undo: (input) => service.undoLearning(input),
      setSettings: (settings) =>
        learningPreference.set(settings).pipe(
          Effect.tap(() => Effect.sync(learningChanged)),
          Effect.orDie,
        ),
      learnFromChat: (agentId) => service.learnFromChat(agentId),
      decideSkillProposal: (input) => service.decideSkillProposal(input),
    },
    instanceTransfer,
    voice,
    speech,
    voiceServer,
    dynamicIsland,
    agentDock,
    cuaDriver,
    computerUseHighlight,
    computerUsePermissionHelp,
    prewarmAgentDatabase: tables.prewarm(),
    trace,
    resourceMonitor,
    machineAlerts,
    localMemory,
    workloadSettings,
    teamStore,
  };
}

function browserAgentChat(store: AgentStore, threads: AgentThreadStore, threadId: string): BrowserAgentChat | null {
  const mainAgentId = store.mainThreadAgentId(threadId);
  if (mainAgentId !== null) return { agentId: mainAgentId, sideThread: null };
  const thread = threads.taskForThread(threadId);
  return thread ? { agentId: thread.agentId, sideThread: { taskId: thread.taskId, title: thread.title } } : null;
}
