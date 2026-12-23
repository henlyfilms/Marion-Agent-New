import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  CHAT_BACKDROP_ITEM_TYPE,
  chatVisualItemType,
  withChatBackdropBubbles,
  withChatBackdropRequesters,
} from "@marion/contracts/chat-visual";
import { sortConversationMessages } from "@marion/contracts/conversation-order";
import type { Feedback, SimilarFeedbackIssue } from "@marion/contracts/feedback";
import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import type {
  AgentModelChoice,
  AgentModelOption,
  AgentSummary,
  AvatarColor,
  AvatarImageInput,
  ConversationMessage,
  ConversationWorkRun,
  CreateAgentInput,
  ImageGenerationInfo,
  McpServerConfig,
  ModelDefaults,
  ModelDefaultsChange,
  PasswordManagerId,
  QueuedMessageReceipt,
  ResolvedAgentRuntime,
  SidebarLayoutSnapshot,
  UpdateAgentInput,
  VideoGenerationInfo,
} from "@marion/contracts/ipc";
import {
  type AgentPermissionLevel,
  agentAccessRank,
  agentComputerUseEnabled,
  agentMemoryEnabled,
  agentNewChatAllowed,
  agentPermissionLevel,
  agentPermissionLevels,
  agentQuickAcknowledgementEnabled,
  COMPUTER_USE_MCP_SERVER_ID,
  CONVERSATION_WORK_RUN_ITEM_TYPE,
  channelAllowsBrowser,
  channelBrowserAgent,
  isMessageReaction,
  isPasswordManagerId,
  isSettingLinkId,
  type MacPermissionId,
  marketplaceSuggestionItemType,
  mcpSignInItemType,
  SETTING_LINK_SCOPES,
  SIGNED_OUT_CHANNEL_MEMBER_ID,
  sameAgentModelChoice,
  settingLinkItemType,
  skillConversationEventItemType,
  VAULT_CHANGE_ITEM_TYPE,
  workspaceAccessEnforced,
} from "@marion/contracts/ipc";
import { isString } from "@marion/contracts/runtime-values";
import { isUiBlockId, normalizeUiBlockSpec } from "@marion/contracts/ui-blocks";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, redactText, registerSecretValue, toLogValue } from "@marion/logging";
import { Effect, Result } from "effect";
import { z } from "zod";
import { type AgentApiKeys, apiKeyFailureLog, type SavedApiKey } from "../agent-api-keys";
import type { AgentClient, AgentProvider } from "../agent-client";
import type { AgentTables } from "../agent-data/agent-tables";
import type { AgentStore } from "../agent-store";
import type { AgentTasks } from "../agent-tasks/agent-tasks";
import type { AgentWaits } from "../agent-waits/agent-waits";
import { attachmentCall } from "../attachment-effects";
import { repairBrowserToolInput } from "../browser-tool-input";
import { MARION_BROWSER_NAMESPACE } from "../browser-tools";
import type { ChannelService } from "../channel-service";
import type { CrmHandle } from "../crm/crm";
import type { ProviderSession } from "../database/provider-sessions";
import type { MailboxStore } from "../mailbox-store";
import {
  ACKNOWLEDGE_REQUEST_ACTIONS,
  acknowledgeRequestToolSchema,
  askUiToolSchema,
  CHAT_VISUAL_PREVIEW_DEFAULT_WIDTH,
  htmlPreviewToolSchema,
  htmlRenderToolSchema,
  MARKETPLACE_APP_IDS,
  removeApiKeyToolSchema,
  requestApiKeyToolSchema,
  requestLocationToolSchema,
  routineReportFailureToolSchema,
  saveApiKeyToolSchema,
  sendToChannelToolSchema,
  setBackdropToolSchema,
  webSearchToolSchema,
} from "../marion-tools";
import {
  agentMcpServers,
  type ClaudeMcpServer,
  codexDeferredMcpServers,
  openCodeMcpServers,
} from "../mcp-provider-shapes";
import type { MissionRunner } from "../missions/mission-runner";
import { handleMissionTool, MISSION_TOOL_NAMES } from "../missions/mission-tools";
import { PASSWORD_MANAGER_BRANDS } from "../password-vault";
import {
  type AppServerRequest,
  type DynamicToolCallParams,
  type DynamicToolResult,
  isRecord,
  PROVIDER_STOPPED_WAITING,
} from "../protocol";
import { handleRoutineFlowTool, type RoutineFlowTools } from "../routine-flows/routine-flow-tools";
import type { StoredStateFailure } from "../stored-state-effects";
import { type VaultItems, vaultClosedText } from "../vault-items";
import { WORKFLOW_ANSWER_TOOL } from "../workflows/workflow-answers";
import {
  handleWorkflowAnswerTool,
  handleWorkflowTool,
  WORKFLOW_CHANGE_TOOL_NAMES,
  WORKFLOW_TOOL_NAMES,
  type WorkflowTools,
} from "../workflows/workflow-tools";
import { AgentInterruptTool } from "./agent-interrupt-tool";
import type { AgentMemories } from "./agent-memories";
import { type AgentMessageBlock, AgentMessageLimits } from "./agent-message-limits";
import { AgentSettingsRefused } from "./agent-settings-refused";
import { type ApprovalAutomationPolicy, NO_APPROVAL_AUTOMATION } from "./approval-automation";
import type { AttachmentGateway } from "./attachment-gateway";
import type { AttentionRegistry, CodexSubagentParent } from "./attention-registry";
import { type AvatarImageDecoder, loadAvatarFile } from "./avatar-file";
import { BILLING_TOOL_NAMES, type BillingToolHost, handleBillingTool } from "./billing-tool";
import { type AccessAsk, BotAccessAsks } from "./bot-access";
import {
  type AgentBrowserProfiles,
  agentBrowserProfileView,
  handleSetBrowserProfileTool,
} from "./browser-profile-tool";
import { saveBrowserScreenshot } from "./browser-screenshot-file";
import type { BrowserUploads } from "./browser-uploads";
import {
  CHANNEL_AGENT_TOOL_NAMES,
  CHANNEL_AGENT_TOOL_NEEDS_LOCAL_PERSON,
  channelAgentToolErrorMessage,
  handleChannelAgentTool,
  listChannelsToolSchema,
} from "./channel-agent-tools";
import type { ChatVisualPreviewHost } from "./chat-visual-preview";
import { type ClientBrowser, isClientBrowserCall, runClientBrowserTool, withClientTabs } from "./client-browser-tools";
import {
  CODER_DEFAULTS,
  type CoderProvider,
  type CoderProviderState,
  coderDefaultsFrom,
  coderFolderAccess,
  type FolderRefusal,
  resolveCoderFolder,
} from "./coder-relay-rules";
import { handleSetCommitCoAuthorTool, type SetCommitCoAuthor } from "./commit-co-author-tool";
import type { ConversationRuntime } from "./conversation-runtime";
import { type AskCouncilInput, askCouncilToolSchema } from "./council";
import { CRM_TOOL_NAMES, handleCrmTool } from "./crm-tool";
import { handleDataTool } from "./data-tools";
import { handleDeleteAgentTool } from "./delete-agent-tool";
import {
  backdropMessageId,
  responseAttachmentMessageId,
  visualReplyFileName,
  visualReplyMessageId,
} from "./delivery-content";
import type { DrainScheduler } from "./drain-scheduler";
import { GMAIL_TOOL_NAMES, type GmailToolHost, gmailAppAnswer, gmailCaller, handleGmailTool } from "./gmail-tool";
import { HistoryTools, historyCursorThread, isHistoryBrowse, MAIN_CHAT_TASK_ID } from "./history-tools";
import { type ImageFitter, READ_IMAGE_MAX_FILE_BYTES, readImageToolSchema } from "./image-reader";
import { handleLearningTool, type LearningToolHost } from "./learning-tools";
import {
  type AgentLibraryFolders,
  libraryFileAgents,
  libraryFileWorkflows,
  listLibraryFolders,
  listLibraryFoldersToolSchema,
  organizeLibrary,
  organizeLibraryToolSchema,
} from "./library-folder-tools";
import { handleLinuxComputerTool, LINUX_COMPUTER_TOOLS, type LinuxComputerToolsHost } from "./linux-computer-tools";
import { handleMacStepTool, MAC_STEP_TOOL } from "./mac-step-tool";
import type { MailboxSync } from "./mailbox-sync";
import {
  type AgentMcpServers,
  findAgentMcpTool,
  handleMcpServerTool,
  isMcpServerTool,
  type MarketplaceAppServer,
  marketplaceAppStatus,
  mcpToolCallResponse,
  searchSignIns,
} from "./mcp-tools";
import type { AgentPinRefusal, MessagePins } from "./message-pins";
import { handleModelDefaultsTool } from "./model-defaults-tool";
import {
  agentAccountSetup,
  agentReasoningEffort,
  effectiveRuntimeView,
  type ListedCustomEndpoint,
  listModelsPayload,
  modelList,
  type ProviderAccountRows,
  type ProviderStatusRow,
  requestedBackupModels,
  requestedRuntime,
  requestedToolModel,
  requireReasoningEffort,
  requireRunnableChange,
  requireRunnableProvider,
} from "./model-tools";
import { OUTSIDE_CHAT_TOOLS } from "./outside-chat";
import { agentWorkspaceConfined } from "./owner-full-access";
import {
  type CoderRecovery,
  handlePersonalTool,
  PERSONAL_TOOLS,
  type PersonalToolsHost,
  type ResumedCoderRun,
  resumedCoderRun,
} from "./personal-tools";
import { lockedAgentIds, privateChatLayout, privateChatRefusal, reachableForPrivateChat } from "./private-chat-guard";
import {
  createAgentToolSchema,
  defaultChoiceInput,
  listModelsToolSchema,
  PROFILE_TOOL_NAMES,
  profileAgentToolErrorMessage,
  profileToolErrorMessage,
  readAgentToolSchema,
  restrictionInput,
  updateProfileToolSchema,
  widensAgentSettings,
} from "./profile-tools";
import { apiKeyFormSpec, browserUserControlResult, locationFormSpec } from "./prompts";
import type { QuotaReading } from "./quota-reservations";
import { ROUTINE_NO_UPDATE_MARKER, ROUTINE_NO_UPDATE_TOOL, ROUTINE_REPORT_FAILURE_TOOL } from "./routine-quiet-runs";
import type { RoutineScheduler } from "./routine-scheduler";
import { type MarionToolResponse, marionToolFailure, marionToolResult } from "./routine-tools";
import {
  captureScreenToolSchema,
  type ScreenCaptureFailed,
  type ScreenCaptureHost,
  type ScreenCaptureImage,
  type ScreenCaptureRequest,
} from "./screen-capture";
import {
  agentAccessSummary,
  type SettingLinkSummary,
  searchChatPlaces,
  searchServerPlaces,
  searchSettingLinks,
  settingLinkSummary,
} from "./setting-links";
import { type AgentSidebar, handleSidebarTool, SIDEBAR_TOOL_NAMES } from "./sidebar-tools";
import { LOCAL_SKILL_TOOL_DEFINITIONS, type LocalSkillTools, runLocalSkillTool } from "./skill-tools";
import { isDynamicToolCall } from "./thread-items";
import { toolCallIdempotencyKey } from "./tool-call-idempotency";
import {
  ANTIGRAVITY_DEFERRED_MCP_NOTE,
  browserToolsPrimer,
  CODEX_DEFERRED_MCP_NOTE,
  DEFERRED_MCP_NOTE,
  deferredCall,
  deferredCallArgumentsError,
  deferredNullValueError,
  discoverTools,
  givesBrowserSchemas,
  mayNameMcpTool,
  namesInSearch,
  OPENCODE_DEFERRED_MCP_NOTE,
  resolveDeferredTool,
  UnknownToolNamesError,
} from "./tool-catalog";
import { ToolOperationFailed, toolStep, toToolOperationFailed } from "./tool-operation";
import type { AgentBrowserHost } from "./turn-lifecycle";
import type { UniversalTeamSource } from "./universal-team-source";
import { handleUniversalTeamTool, isUniversalTeamToolCall } from "./universal-team-tools";
import { unknownAgentMessage } from "./unknown-agent";
import { handleUpdateAgentsTool } from "./update-agents-tool";
import { READ_VIDEO_DEFAULT_FRAMES, readVideoToolSchema, type VideoReaderHost } from "./video-reader";
import { visualPageText } from "./visual-page-text";
import { workRunMessageId } from "./work-run-cards";
import { effectiveAgentFolders } from "./workspace-sandbox";

const logger = createMarionLogger("marion-tool-router");

const secretKeyArgument = z.object({ key: z.string() });

const API_KEY_TOOLS: ReadonlySet<string> = new Set([
  "request_api_key",
  "list_api_keys",
  "remove_api_key",
  "save_api_key",
]);

const VAULT_ITEM_TOOLS: ReadonlySet<string> = new Set([
  "list_logins",
  "submit_secret",
  "request_takeover",
  "list_vault_items",
  "request_vault_item",
  "save_vault_item",
  "delete_vault_item",
]);

function lowerCaseColor(color: string): AvatarColor {
  return `#${color.slice(1).toLowerCase()}`;
}

function requestAborted(signal: AbortSignal | undefined) {
  return Effect.callback<never>((resume) => {
    const abort = () => resume(Effect.interrupt);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    return Effect.sync(() => signal?.removeEventListener("abort", abort));
  });
}

const AGENT_MEMORY_TOOLS: ReadonlySet<string> = new Set([
  "search_memories",
  "list_memories",
  "set_memory_inclusion",
  "remember",
  "forget_memory",
]);

const LISTED_DESCRIPTION_LENGTH = 300;

const PIN_REFUSALS: Record<AgentPinRefusal, string> = {
  "not-found": "That message cannot be pinned: it is still streaming, it is a status line, or it was deleted.",
  limit: "This chat has 50 pins, the most it keeps. Ask the user which pin to remove, or unpin one of yours.",
  "pinned-by-person": "A person pinned that message. Only a person can unpin it; tell the user.",
  "not-pinnable-chat": "This chat keeps no pins. Pins are only in your own chat and its side threads.",
};

type FeedbackSendResult =
  | {
      readonly status: "sent";
      readonly url: string;
      readonly number: number;
      readonly comment: boolean;
    }
  | { readonly status: "signedOut" }
  | { readonly status: "limited"; readonly daily: boolean; readonly retryAfterSeconds: number | null };

export type FeedbackWithdrawResult =
  | { readonly status: "withdrawn" }
  | { readonly status: "signedOut" }
  | { readonly status: "notYours" }
  | { readonly status: "unavailable" }
  | { readonly status: "moved" }
  | { readonly status: "limited"; readonly retryAfterSeconds: number | null };

export type AgentMessageSteer =
  | "steered"
  | "recipient-queues"
  | "provider-unsupported"
  | "routine-run"
  | "steer-failed"
  | null;

export interface AgentFeedback {
  signedIn(): boolean;
  similar(title: string): Effect.Effect<SimilarFeedbackIssue[]>;
  send(feedback: Feedback): Effect.Effect<FeedbackSendResult, ToolOperationFailed>;
  withdraw(number: number): Effect.Effect<FeedbackWithdrawResult, ToolOperationFailed>;
}

const ROUTINE_RUN_TURNS = 200;

interface RoutineRunTurn {
  ended: "failed" | "quiet" | null;
  paused: { agentId: string; routineId: string; updatedAt: string }[];
}

export interface McpServerOwnerHooks {
  added(mcpServerId: string, personId: string): Effect.Effect<void, { readonly cause: unknown }>;
  removed(mcpServerId: string): Effect.Effect<void, { readonly cause: unknown }>;
}

function listedDescription(description: string): string {
  const characters = Array.from(description);
  if (characters.length <= LISTED_DESCRIPTION_LENGTH) return description;
  return `${characters
    .slice(0, LISTED_DESCRIPTION_LENGTH - 1)
    .join("")
    .trimEnd()}…`;
}

function captureFailure(failure: ScreenCaptureFailed) {
  return marionToolFailure(failure.reason);
}

const MAC_PERMISSION_NAMES: Record<MacPermissionId, string> = {
  "screen-recording": "Screen Recording",
  accessibility: "Accessibility",
};

export interface MarionToolRouterHooks {
  listAgents(): AgentSummary[];
  listModels(): AgentModelOption[];
  hiddenModels?(provider: AgentProvider): ReadonlySet<string> | undefined;
  agentModels(choice: Pick<AgentModelChoice, "provider" | "providerAccountId">): AgentModelOption[];
  providerAccounts: ProviderAccountRows;
  providerStatuses(): readonly ProviderStatusRow[];
  customEndpoints(): readonly ListedCustomEndpoint[];
  preferredProvider(): AgentProvider;
  modelDefaults(): ModelDefaults;
  setModelDefaults(change: ModelDefaultsChange): Effect.Effect<ModelDefaults, ToolOperationFailed>;
  resolvedRuntime(agent: AgentSummary): ResolvedAgentRuntime;
  createAgent(
    input: CreateAgentInput,
    configure?: (agent: AgentSummary) => Effect.Effect<AgentSummary, ToolOperationFailed>,
  ): Effect.Effect<AgentSummary, ToolOperationFailed>;
  updateAgent(input: UpdateAgentInput, initiatingAgentId: string): Effect.Effect<AgentSummary, ToolOperationFailed>;
  ensureAgentDeletable(agentId: string): Effect.Effect<void, ToolOperationFailed>;
  deleteAgent(agentId: string): Effect.Effect<void, ToolOperationFailed>;
  setAvatar(agentId: string, image: AvatarImageInput | null): Effect.Effect<AgentSummary, ToolOperationFailed>;
  enabledMcpServers(agentId?: string): McpServerConfig[];
  computerUseMissingPermissions?(): readonly MacPermissionId[];
  emitError(code: string, error: unknown, agentId?: string): void;
  redactMcp(text: string): string;
  redactMcpForAgent(text: string): string;
  runsTurn(agentId: string): boolean;
  interrupt(agentId: string, turnId: string, mayStop: () => boolean): Effect.Effect<boolean, ToolOperationFailed>;
  turnActivity(agentId: string, turnId: string | null): { startedAt: number | null; lastEventAt: number | null };
  turnUnfinished(turnId: string): boolean;
  startedTask(turnId: string): void;
  requestNoUpdate(
    agentId: string,
    threadId: string,
    turnId: string,
    channelRun: boolean,
  ): "quiet" | "shown" | "unanswered" | null;
  reportRoutineFailure(agentId: string, turnId: string, reason: string, channelRun: boolean): boolean;
  requestNewChat(agentId: string): void;
  steerAgentMessage(recipientAgentId: string, deliveryId: string): Effect.Effect<AgentMessageSteer>;
  searchWeb(agentId: string, query: string): Effect.Effect<string, ToolOperationFailed>;
  askCouncil(
    agentId: string,
    input: AskCouncilInput,
    show: (run: ConversationWorkRun) => void,
  ): Effect.Effect<string, ToolOperationFailed>;
  providerVersion(provider: AgentProvider): string | null;
  readCoderQuota?(provider: AgentProvider, model: string): Effect.Effect<QuotaReading>;
  coderUsageLimit?(provider: AgentProvider, model: string): { limited: boolean; resetsAt: number | null };
  refreshProviderStatus?(provider: AgentProvider): Effect.Effect<void>;
  settleCoderRun?(agentId: string, recovery: CoderRecovery): Effect.Effect<void, ToolOperationFailed>;
  builderRunsChanged?(): void;
  coderMcpServers?(agentId: string): Effect.Effect<Record<string, ClaudeMcpServer>>;
  agentFolderRefusal?(agentId: string, folder: string): Effect.Effect<FolderRefusal | null>;
  grantAgentFolder?(agentId: string, folder: string): Effect.Effect<FolderRefusal | null, ToolOperationFailed>;
}

export interface MarionToolRouterOptions {
  messageLimits?: AgentMessageLimits;
  universalTeam?: UniversalTeamSource | null;
  learning?: LearningToolHost | null;
  capturedSteps?: (session: ProviderSession) => Effect.Effect<Map<string, string> | null, ToolOperationFailed>;
  store: AgentStore;
  mailbox: MailboxStore;
  mailboxSync: MailboxSync;
  conversation: ConversationRuntime;
  attention: AttentionRegistry;
  browser: AgentBrowserHost;
  browserUploads: BrowserUploads;
  attachments: AttachmentGateway;
  channels: ChannelService;
  routines: RoutineScheduler;
  memories: AgentMemories;
  waits: AgentWaits;
  tasks: AgentTasks;
  messagePins: MessagePins;
  drain: DrainScheduler;
  tables: AgentTables | null;
  sidebarLayout: AgentSidebar | null;
  libraryFolders: AgentLibraryFolders | null;
  localSkillTools?: (() => LocalSkillTools) | undefined;
  routineFlowTools?: (() => RoutineFlowTools) | undefined;
  workflowTools?: (() => WorkflowTools) | undefined;
  chosenTimezone?: (() => string | null) | undefined;
  approvalAutomation?: ApprovalAutomationPolicy | undefined;
  visualPreview?: ChatVisualPreviewHost | null | undefined;
  setCommitCoAuthor?: SetCommitCoAuthor | undefined;
  screenCapture?: ScreenCaptureHost | null | undefined;
  videoReader?: VideoReaderHost | null | undefined;
  fitImage?: ImageFitter | null | undefined;
  avatarDecoder?: AvatarImageDecoder | null | undefined;
  mcpServers?: AgentMcpServers | null | undefined;
  marketplaceAppServer?: ((appId: string) => MarketplaceAppServer | null) | undefined;
  githubConnected?: (() => boolean) | undefined;
  passwordManagerConnected?: ((manager: PasswordManagerId) => boolean) | undefined;
  browserProfiles?: (() => AgentBrowserProfiles | null) | undefined;
  crm?: (() => CrmHandle | null) | undefined;
  gmail?: (() => GmailToolHost | null) | undefined;
  billing?: (() => BillingToolHost | null) | undefined;
  missions?: (() => MissionRunner | null) | undefined;
  crmAgentVisibleToMembers?: ((agentId: string) => boolean) | undefined;
  personCanAdminister?: ((personId: string) => boolean) | undefined;
  mcpServerOwners?: McpServerOwnerHooks | undefined;
  apiKeys?: AgentApiKeys | null | undefined;
  vaultItems?: VaultItems | null | undefined;
  codexSubagentParent?: ((childThreadId: string) => CodexSubagentParent | undefined) | undefined;
  clientBrowser?: ClientBrowser | null | undefined;
  fromChrome?: ((deliveryId: string) => boolean) | undefined;
  personalTools?: PersonalToolsHost | null | undefined;
  linuxComputer?: LinuxComputerToolsHost | null | undefined;
  hooks: MarionToolRouterHooks;
}

export class MarionToolRouter {
  readonly #history: HistoryTools;
  readonly #store: AgentStore;
  readonly #mailbox: MailboxStore;
  readonly #messageLimits: AgentMessageLimits;
  readonly #universalTeam: UniversalTeamSource | null;
  readonly #learning: LearningToolHost | null;
  readonly #personalTools: PersonalToolsHost | null;
  readonly #linuxComputer: LinuxComputerToolsHost | null;
  readonly #mailboxSync: MailboxSync;
  readonly #conversation: ConversationRuntime;
  readonly #attention: AttentionRegistry;
  readonly #codexSubagentParent: (childThreadId: string) => CodexSubagentParent | undefined;
  readonly #browser: AgentBrowserHost;
  readonly #browserUploads: BrowserUploads;
  readonly #clientBrowser: ClientBrowser | null;
  readonly #fromChrome: (deliveryId: string) => boolean;
  readonly #attachments: AttachmentGateway;
  readonly #channels: ChannelService;
  readonly #routines: RoutineScheduler;
  readonly #memories: AgentMemories;
  readonly #waits: AgentWaits;
  readonly #tasks: AgentTasks;
  readonly #messagePins: MessagePins;
  readonly #drain: DrainScheduler;
  readonly #tables: AgentTables | null;
  readonly #sidebarLayout: AgentSidebar | null;
  readonly #libraryFolders: AgentLibraryFolders | null;
  readonly #localSkillTools: (() => LocalSkillTools) | undefined;
  readonly #routineFlowTools: (() => RoutineFlowTools) | undefined;
  readonly #workflowTools: (() => WorkflowTools) | undefined;
  readonly #chosenTimezone: (() => string | null) | undefined;
  readonly #approvalAutomation: ApprovalAutomationPolicy;
  readonly #visualPreview: ChatVisualPreviewHost | null;
  readonly #setCommitCoAuthor: SetCommitCoAuthor | null;
  readonly #screenCapture: ScreenCaptureHost | null;
  readonly #videoReader: VideoReaderHost | null;
  readonly #fitImage: ImageFitter | null;
  readonly #avatarDecoder: AvatarImageDecoder | null;
  readonly #mcpServers: AgentMcpServers | null;
  readonly #marketplaceAppServer: (appId: string) => MarketplaceAppServer | null;
  readonly #githubConnected: () => boolean;
  readonly #passwordManagerConnected: (manager: PasswordManagerId) => boolean;
  readonly #routineRunTurns = new Map<string, RoutineRunTurn>();
  readonly #browserProfiles: () => AgentBrowserProfiles | null;
  readonly #crm: () => CrmHandle | null;
  readonly #gmail: () => GmailToolHost | null;
  readonly #billing: () => BillingToolHost | null;
  readonly #accessAsks = new BotAccessAsks();
  readonly #missions: () => MissionRunner | null;
  readonly #crmAgentVisibleToMembers: (agentId: string) => boolean;
  readonly #personCanAdminister: (personId: string) => boolean;
  readonly #mcpServerOwners: McpServerOwnerHooks | null;
  readonly #apiKeys: AgentApiKeys | null;
  readonly #vaultItems: VaultItems | null;
  readonly #hooks: MarionToolRouterHooks;
  readonly #interruptTool: AgentInterruptTool;
  readonly #browserSchemasGiven = new Set<string>();

  constructor(options: MarionToolRouterOptions) {
    this.#history = new HistoryTools({
      store: options.store,
      redact: options.hooks.redactMcpForAgent,
      capturedSteps: options.capturedSteps ?? (() => Effect.succeed(null)),
      pageText: (attachmentId) =>
        options.mailbox.resolveAttachment(attachmentId).pipe(
          Effect.flatMap((file) =>
            file ? Effect.tryPromise(() => readFile(file.path, "utf8")) : Effect.succeed(null),
          ),
          Effect.map((html) => (html === null ? null : visualPageText(html))),
          Effect.catch(() => Effect.succeed(null)),
        ),
      recentThreads: (agentId, after, limit, last) => options.tasks.recent(agentId, after, limit, last),
    });
    this.#store = options.store;
    this.#mailbox = options.mailbox;
    this.#messageLimits = options.messageLimits ?? new AgentMessageLimits();
    this.#universalTeam = options.universalTeam ?? null;
    this.#learning = options.learning ?? null;
    this.#personalTools = options.personalTools ?? null;
    this.#linuxComputer = options.linuxComputer ?? null;
    this.#mailboxSync = options.mailboxSync;
    this.#conversation = options.conversation;
    this.#attention = options.attention;
    this.#codexSubagentParent = options.codexSubagentParent ?? (() => undefined);
    this.#browser = options.browser;
    this.#browserUploads = options.browserUploads;
    this.#clientBrowser = options.clientBrowser ?? null;
    this.#fromChrome = options.fromChrome ?? (() => false);
    this.#attachments = options.attachments;
    this.#channels = options.channels;
    this.#routines = options.routines;
    this.#memories = options.memories;
    this.#waits = options.waits;
    this.#tasks = options.tasks;
    this.#messagePins = options.messagePins;
    this.#drain = options.drain;
    this.#tables = options.tables;
    this.#sidebarLayout = options.sidebarLayout;
    this.#libraryFolders = options.libraryFolders;
    this.#localSkillTools = options.localSkillTools;
    this.#routineFlowTools = options.routineFlowTools;
    this.#workflowTools = options.workflowTools;
    this.#chosenTimezone = options.chosenTimezone;
    this.#approvalAutomation = options.approvalAutomation ?? NO_APPROVAL_AUTOMATION;
    this.#visualPreview = options.visualPreview ?? null;
    this.#setCommitCoAuthor = options.setCommitCoAuthor ?? null;
    this.#screenCapture = options.screenCapture ?? null;
    this.#videoReader = options.videoReader ?? null;
    this.#fitImage = options.fitImage ?? null;
    this.#avatarDecoder = options.avatarDecoder ?? null;
    this.#mcpServers = options.mcpServers ?? null;
    this.#marketplaceAppServer = options.marketplaceAppServer ?? (() => null);
    this.#githubConnected = options.githubConnected ?? (() => false);
    this.#passwordManagerConnected = options.passwordManagerConnected ?? (() => false);
    this.#browserProfiles = options.browserProfiles ?? (() => null);
    this.#crm = options.crm ?? (() => null);
    this.#gmail = options.gmail ?? (() => null);
    this.#billing = options.billing ?? (() => null);
    this.#missions = options.missions ?? (() => null);
    this.#crmAgentVisibleToMembers = options.crmAgentVisibleToMembers ?? (() => true);
    this.#personCanAdminister = options.personCanAdminister ?? (() => true);
    this.#mcpServerOwners = options.mcpServerOwners ?? null;
    this.#apiKeys = options.apiKeys ?? null;
    this.#vaultItems = options.vaultItems ?? null;
    this.#hooks = options.hooks;
    this.#interruptTool = new AgentInterruptTool({
      store: options.store,
      mailbox: options.mailbox,
      mailboxSync: options.mailboxSync,
      conversation: options.conversation,
      channels: options.channels,
      drain: options.drain,
      hooks: {
        listAgents: () => options.hooks.listAgents(),
        interrupt: (agentId, turnId, mayStop) => options.hooks.interrupt(agentId, turnId, mayStop),
        waitsForOwnerApproval: (agentId, turnId) => options.attention.approvalPendingForTurn(agentId, turnId),
      },
    });
  }

  #asSubagentParent(params: DynamicToolCallParams): DynamicToolCallParams {
    if (this.#conversation.agentForThread(params.threadId)) return params;
    const parent = this.#codexSubagentParent(params.threadId);
    if (!parent || this.#conversation.agentForThread(parent.threadId) !== parent.agentId) return params;
    return { ...params, threadId: parent.threadId, turnId: parent.turnId };
  }

  readonly handle = Effect.fn("MarionToolRouter.handle")(function* (
    this: MarionToolRouter,
    client: AgentClient,
    request: AppServerRequest,
  ) {
    if (request.signal?.aborted) return;
    request.signal?.addEventListener(
      "abort",
      () => this.#attention.cancelRequest(client, request.id, request.signal?.reason === PROVIDER_STOPPED_WAITING),
      { once: true },
    );
    const reportFailure = (error: unknown) =>
      Effect.sync(() => {
        if (client.running) {
          try {
            client.respondError(request.id, { code: -32603, message: String(error) });
          } catch {}
        }
        this.#hooks.emitError("server_request_failed", error);
      });
    return yield* Effect.gen({ self: this }, function* () {
      switch (request.method) {
        case "item/commandExecution/requestApproval":
          this.#attention.surfaceApproval(client, request, "command");
          return;
        case "item/fileChange/requestApproval":
          this.#attention.surfaceApproval(client, request, "file-change");
          return;
        case "item/permissions/requestApproval":
          this.#attention.surfaceApproval(client, request, "permissions");
          return;
        case "applyPatchApproval":
        case "execCommandApproval":
          this.#attention.surfaceLegacyApproval(client, request);
          return;
        case "item/tool/call": {
          if (!isDynamicToolCall(request.params)) throw new Error("Invalid dynamic tool request.");
          let params = this.#asSubagentParent(request.params);
          const fromSubagent = params.threadId !== request.params.threadId;
          if (this.#outsideChatRefuses(params)) {
            client.respond(request.id, marionToolFailure(sourceText("error.agent.outsideChatTool")));
            return;
          }
          if (params.namespace === "marion") {
            const { threadId } = params;
            const invalid = (text = sourceText("error.agent.toolRequestInvalid")) => {
              const note = this.#deferredMcpNote(client, threadId);
              return note ? `${text} ${note}` : text;
            };
            if (params.tool === "tool_search" || params.tool === "tool_describe") {
              const agentId = this.#conversation.agentForThread(params.threadId);
              if (!agentId) throw new Error("The calling Marion Agent agent is unknown.");
              let result: ReturnType<typeof discoverTools>;
              try {
                this.#requireAgent(agentId);
                result = discoverTools(params, client.provider);
              } catch (error) {
                client.respond(
                  request.id,
                  marionToolFailure(
                    !(error instanceof UnknownToolNamesError)
                      ? invalid()
                      : mayNameMcpTool(error.names)
                        ? invalid(error.message)
                        : error.message,
                  ),
                );
                return;
              }
              if (givesBrowserSchemas(result)) this.#browserSchemasGiven.add(params.threadId);
              const signIns = yield* this.#searchSignIns(agentId, params);
              if (request.signal?.aborted || !client.running) return;
              const deferredMcp =
                params.tool === "tool_search" ||
                ("notFound" in result && Array.isArray(result.notFound) && mayNameMcpTool(result.notFound))
                  ? this.#deferredMcpNote(client, threadId)
                  : null;
              const found = deferredMcp ? { ...result, mcpTools: deferredMcp } : result;
              client.respond(
                request.id,
                marionToolResult(signIns.length > 0 ? { ...found, mcpServers: signIns } : found),
              );
              return;
            }
            if (params.tool === "tool_call") {
              const resolved = resolveDeferredTool(params, client.provider);
              if (!resolved) {
                const mcpResult =
                  client.provider === "antigravity" ? yield* this.#userMcpTool(client, request, params) : null;
                if (request.signal?.aborted || !client.running) return;
                client.respond(
                  request.id,
                  mcpResult ??
                    marionToolFailure(
                      deferredCallArgumentsError(params, client.provider, () =>
                        this.#deferredMcpNote(client, threadId),
                      ) ?? invalid(),
                    ),
                );
                return;
              }
              const nullValue = deferredNullValueError(resolved, client.provider);
              if (nullValue) {
                client.respond(request.id, marionToolFailure(nullValue));
                return;
              }
              params = resolved;
              if (this.#outsideChatRefuses(params)) {
                client.respond(request.id, marionToolFailure(sourceText("error.agent.outsideChatTool")));
                return;
              }
            }
          }
          if (params.namespace === "marion" && (params.tool === "history_search" || params.tool === "history_read")) {
            const scope = this.#conversation.historyScope(params.threadId, client);
            if (!scope || this.#channels.store.channelForThread(scope.threadId)) {
              client.respond(request.id, marionToolFailure(sourceText("error.agent.historyUnavailable")));
              return;
            }
            const mainThreadId = this.#store.list().find((agent) => agent.id === scope.agentId)?.threadId ?? null;
            const ownsThread = (threadId: string) => {
              const task = this.#tasks.taskForThread(threadId);
              return threadId === mainThreadId || (task !== null && this.#tasks.has(scope.agentId, task));
            };
            const ownConversation = !this.#tasks.outsideChat(scope.threadId) && ownsThread(scope.threadId);
            const taskId = isRecord(params.arguments) ? params.arguments.taskId : undefined;
            const cursorThreadId =
              taskId === undefined && ownConversation && isRecord(params.arguments)
                ? historyCursorThread(
                    params.tool === "history_read" ? params.arguments.before : params.arguments.cursor,
                  )
                : null;
            const cursorTarget = cursorThreadId !== null && ownsThread(cursorThreadId) ? cursorThreadId : null;
            const targetThreadId =
              taskId === undefined
                ? (cursorTarget ?? scope.threadId)
                : !ownConversation
                  ? null
                  : taskId === MAIN_CHAT_TASK_ID
                    ? mainThreadId
                    : typeof taskId === "string" && this.#tasks.has(scope.agentId, taskId)
                      ? this.#tasks.require(scope.agentId, taskId).threadId
                      : null;
            const browse = isHistoryBrowse(params.tool, params.arguments);
            if (browse && !ownConversation) {
              client.respond(request.id, marionToolFailure(sourceText("error.agent.historyUnavailable")));
              return;
            }
            if (!browse && targetThreadId === null) {
              client.respond(request.id, marionToolFailure(sourceText("error.backend.threadNotFound")));
              return;
            }
            const searchAll =
              ownConversation &&
              params.tool === "history_search" &&
              taskId === undefined &&
              isRecord(params.arguments) &&
              params.arguments.cursor === undefined;
            const readsOne =
              params.tool === "history_search" &&
              taskId !== undefined &&
              isRecord(params.arguments) &&
              params.arguments.query === undefined &&
              params.arguments.cursor === undefined;
            const limit = isRecord(params.arguments) ? params.arguments.limit : undefined;
            const history = browse
              ? this.#history.threads(scope.agentId, scope.threadId, params.arguments)
              : searchAll
                ? this.#history.searchAll(scope.agentId, scope.threadId, params.arguments)
                : readsOne
                  ? this.#history.call(scope.agentId, targetThreadId ?? scope.threadId, "history_read", {
                      ...(typeof limit === "number" ? { limit } : {}),
                    })
                  : this.#history.call(scope.agentId, targetThreadId ?? scope.threadId, params.tool, params.arguments);
            const historyFailure = (error: unknown) =>
              Effect.sync(() => {
                if (error instanceof z.ZodError) {
                  const detail = error.issues
                    .map((issue) => `${issue.path.join(".") || "arguments"}: ${issue.message}`)
                    .join(" ");
                  return marionToolFailure(sourceText("error.agent.historyArgumentsInvalid", { detail }));
                }
                logger.warn("A Marion Agent history tool failed.", { tool: params.tool, error: toLogValue(error) });
                return marionToolFailure(sourceText("error.agent.historyUnavailable"));
              });
            const result = yield* history.pipe(
              Effect.catch((failure) => historyFailure(failure.cause)),
              Effect.catchDefect(historyFailure),
            );
            const currentScope = this.#conversation.historyScope(params.threadId, client);
            if (!request.signal?.aborted && client.running)
              client.respond(
                request.id,
                currentScope?.threadId === scope.threadId
                  ? result
                  : marionToolFailure(sourceText("error.agent.historyUnavailable")),
              );
            return;
          }
          const toolRequest: AppServerRequest & { params: DynamicToolCallParams } = {
            ...request,
            params,
            ...(fromSubagent ? { subagent: true as const } : {}),
          };
          if (toolRequest.params.namespace === MARION_BROWSER_NAMESPACE) {
            const agentId = this.#conversation.agentForThread(toolRequest.params.threadId);
            if (!agentId) throw new Error("The browsing Marion Agent agent is unknown.");
            const channelRefusal = this.#channelBrowserRefusal(
              this.#conversation.publicThreadId(agentId, toolRequest.params.threadId),
              agentId,
            );
            if (channelRefusal) {
              client.respond(toolRequest.id, channelRefusal);
              return;
            }
            const callArgs = repairBrowserToolInput(toolRequest.params.tool, toolRequest.params.arguments).value;
            if (isClientBrowserCall(toolRequest.params.tool, callArgs)) {
              const signal = toolRequest.signal;
              if (signal?.aborted) return;
              const agent = this.#conversation.requireKnownAgent(agentId);
              const result = yield* runClientBrowserTool(
                this.#clientBrowser,
                this.#chromeRequesters(agentId, toolRequest.params.turnId),
                { id: agentId, name: agent.name },
                toolRequest.params.tool,
                callArgs,
              ).pipe(
                Effect.flatMap((chromeResult) =>
                  toolRequest.params.tool === "screenshot"
                    ? saveBrowserScreenshot(() => agent.workspacePath, callArgs, chromeResult)
                    : Effect.succeed(chromeResult),
                ),
                Effect.raceFirst(requestAborted(signal)),
              );
              if (signal?.aborted || !client.running) return;
              client.respond(toolRequest.id, this.#withBrowserPrimer(toolRequest.params.threadId, result));
              return;
            }
            if (this.#vaultItems && VAULT_ITEM_TOOLS.has(toolRequest.params.tool)) yield* this.#vaultItems.reload();
            if (toolRequest.params.tool === "request_takeover" || toolRequest.params.tool === "submit_secret") {
              const result = yield* this.#attention.surfaceBrowserTakeover(client, toolRequest);
              if (client.running) client.respond(toolRequest.id, result);
              return;
            }
            if (toolRequest.params.tool === "request_vault_item") {
              const result = yield* this.#attention.requestVaultItem(client, toolRequest, {
                ...toolRequest.params,
                threadId: this.#conversation.publicThreadId(agentId, toolRequest.params.threadId),
                ownerAgentId: agentId,
              });
              if (result && client.running) client.respond(toolRequest.id, result);
              return;
            }
            const params = {
              ...toolRequest.params,
              threadId: this.#conversation.publicThreadId(agentId, toolRequest.params.threadId),
              ownerAgentId: agentId,
            };
            const callTabId = isRecord(callArgs) && isString(callArgs.tabId) ? callArgs.tabId : undefined;
            if (this.#attention.browserTakeoverBlocks(agentId, params.threadId, callTabId)) {
              client.respond(toolRequest.id, {
                success: false,
                contentItems: [{ type: "inputText", text: "Browser tools are unavailable during user takeover." }],
              });
              return;
            }
            const userControl = (tabId: string) =>
              this.#browser.awaitUserControlRelease(tabId).pipe(Effect.as(browserUserControlResult()));
            const operation = Effect.gen({ self: this }, function* () {
              const heldTabId = this.#browser.userControlTabFor(params);
              if (heldTabId) return yield* userControl(heldTabId);
              switch (params.tool) {
                case "upload_files":
                  return yield* this.#browserUploads.uploadFiles(agentId, params);
                case "list_logins":
                  return yield* this.#attention.listVaultLogins(params);
                case "list_vault_items":
                  return yield* this.#attention.listVaultItems(params);
                case "save_vault_item":
                  return yield* this.#attention.saveVaultItem(params, () =>
                    this.#requestedByPerson(agentId, params.turnId, params.threadId),
                  );
                case "delete_vault_item":
                  return yield* this.#attention.deleteVaultItem(params);
                case "request_link_payment":
                  return yield* this.#attention.requestLinkPayment(params);
                default: {
                  const linkVault = yield* this.#attention.linkCardVault(client, toolRequest, params);
                  if (linkVault && !("secret" in linkVault)) return linkVault;
                  const result = yield* this.#browser.handleDynamicTool(params, {
                    onUserControl: userControl,
                    cardVault: linkVault ?? this.#attention.cardVault(client, toolRequest, params),
                  });
                  if (params.tool === "list_tabs")
                    return withClientTabs(result, this.#clientBrowser, this.#chromeRequesters(agentId, params.turnId));
                  if (params.tool !== "screenshot") return result;
                  const workspacePath = () => this.#conversation.requireKnownAgent(agentId).workspacePath;
                  return yield* saveBrowserScreenshot(workspacePath, params.arguments, result);
                }
              }
            });
            const signal = toolRequest.signal;
            if (signal?.aborted) return;
            const result = yield* operation.pipe(
              Effect.raceFirst(requestAborted(signal)),
              Effect.onInterrupt(() => Effect.sync(() => this.#browser.endControl(params.threadId, params.turnId))),
            );
            if (signal?.aborted || !client.running) return;
            client.respond(toolRequest.id, this.#withBrowserPrimer(toolRequest.params.threadId, result));
            return;
          }
          if (toolRequest.params.namespace === "marion") {
            if (toolRequest.params.tool === "ask_user") {
              this.#attention.surfaceDynamicPrompt(client, toolRequest);
              return;
            }
            if (toolRequest.params.tool === "ask_ui") {
              this.#askUi(client, toolRequest, toolRequest.params);
              return;
            }
            if (toolRequest.params.tool === "acknowledge_request") {
              this.#acknowledgeRequest(client, toolRequest, toolRequest.params);
              return;
            }
            if (toolRequest.params.tool === "capture_screen" || toolRequest.params.tool === "list_capture_sources") {
              const result = yield* this.#screenCaptureTool(client, toolRequest, toolRequest.params);
              if (!toolRequest.signal?.aborted && client.running) client.respond(toolRequest.id, result);
              return;
            }
            if (toolRequest.params.tool === "request_location") {
              const result = this.#locationTool(client, toolRequest, toolRequest.params);
              if (result && !toolRequest.signal?.aborted && client.running) client.respond(toolRequest.id, result);
              return;
            }
            if (API_KEY_TOOLS.has(toolRequest.params.tool)) {
              const result = yield* this.#apiKeyTool(client, toolRequest, toolRequest.params);
              if (result && !toolRequest.signal?.aborted && client.running) client.respond(toolRequest.id, result);
              return;
            }
            if (isMcpServerTool(toolRequest.params.tool)) {
              const result = yield* this.#mcpServerTool(client, toolRequest, toolRequest.params);
              if (!toolRequest.signal?.aborted && client.running) client.respond(toolRequest.id, result);
              return;
            }
            const tool = toolRequest.params.tool;
            const correctableFailure = (error: unknown) =>
              Effect.sync(() => {
                const message = this.#hooks.redactMcp(
                  CHANNEL_AGENT_TOOL_NAMES.has(tool)
                    ? channelAgentToolErrorMessage(tool, error)
                    : profileAgentToolErrorMessage(tool, error),
                );
                if (!(error instanceof z.ZodError))
                  logger.warn("A Marion Agent tool failed.", { tool, error: message });
                return marionToolFailure(message);
              });
            const correctableTool =
              PROFILE_TOOL_NAMES.has(tool) ||
              CHANNEL_AGENT_TOOL_NAMES.has(tool) ||
              SIDEBAR_TOOL_NAMES.has(tool) ||
              tool.startsWith("channel_") ||
              tool === "list_channels" ||
              tool === "attach_files_to_response" ||
              tool === "read_image" ||
              tool === "list_library_folders" ||
              tool === "organize_library" ||
              tool === "send_message" ||
              tool === "ask_council" ||
              tool === "web_search";
            const correctable = (cause: unknown) =>
              correctableTool ||
              ((WORKFLOW_TOOL_NAMES.has(tool) ||
                CRM_TOOL_NAMES.has(tool) ||
                GMAIL_TOOL_NAMES.has(tool) ||
                BILLING_TOOL_NAMES.has(tool) ||
                tool === MAC_STEP_TOOL) &&
                cause instanceof z.ZodError);
            const response = this.#handleMarionTool(client, toolRequest, toolRequest.params).pipe(
              Effect.catch((failure) =>
                correctable(failure.cause) ? correctableFailure(failure.cause) : Effect.fail(failure),
              ),
              Effect.catchDefect((defect) => (correctable(defect) ? correctableFailure(defect) : Effect.die(defect))),
              Effect.tap((result) =>
                Effect.sync(() => {
                  client.respond(toolRequest.id, result);
                }),
              ),
            );
            if (tool === "attach_files_to_response" || tool === "html_render" || tool === "set_backdrop")
              yield* Effect.uninterruptible(response);
            else if (
              tool === "web_search" ||
              tool === "ask_council" ||
              tool === "read_video" ||
              GMAIL_TOOL_NAMES.has(tool) ||
              BILLING_TOOL_NAMES.has(tool) ||
              LINUX_COMPUTER_TOOLS.has(tool)
            ) {
              if (toolRequest.signal?.aborted) return;
              yield* response.pipe(Effect.raceFirst(requestAborted(toolRequest.signal)));
            } else yield* response;
            return;
          }
          throw new Error(`Unsupported dynamic tool namespace: ${toolRequest.params.namespace}`);
        }
        case "item/tool/requestUserInput":
          this.#attention.surfacePrompt(client, request);
          return;
        case "mcpServer/elicitation/request":
          this.#attention.surfaceMcpElicitation(client, request);
          return;
        case "currentTime/read":
          client.respond(request.id, { currentTimeAt: Math.floor(Date.now() / 1_000) });
          return;
        default:
          client.respondError(request.id, {
            code: -32601,
            message: `Marion Agent does not implement server request ${request.method}.`,
          });
      }
    }).pipe(
      Effect.catch((failure) => reportFailure(failure.cause)),
      Effect.catchDefect(reportFailure),
    );
  }).bind(this);

  #deferredMcpNote(client: AgentClient, threadId: string): string | null {
    if (client.deferredMcpTools?.(threadId)) return DEFERRED_MCP_NOTE;
    if (client.provider === "opencode")
      return openCodeMcpServers(this.#mcpServers?.list() ?? []).length > 0 ? OPENCODE_DEFERRED_MCP_NOTE : null;
    if (client.provider === "antigravity") {
      const agentId = this.#conversation.agentForThread(threadId);
      return agentId && (this.#mcpServers?.forAgent(agentId).length ?? 0) > 0 ? ANTIGRAVITY_DEFERRED_MCP_NOTE : null;
    }
    if (client.provider !== "codex") return null;
    return codexDeferredMcpServers(this.#mcpServers?.list() ?? []).length > 0 ? CODEX_DEFERRED_MCP_NOTE : null;
  }

  readonly #userMcpTool = Effect.fn("MarionToolRouter.userMcpTool")(function* (
    this: MarionToolRouter,
    client: AgentClient,
    request: AppServerRequest,
    params: DynamicToolCallParams,
  ) {
    const servers = this.#mcpServers;
    const agentId = this.#conversation.agentForThread(params.threadId);
    const call = deferredCall(params);
    const found = servers && agentId && call ? findAgentMcpTool(servers.forAgent(agentId), call.name) : null;
    if (!servers || !agentId || !call || !found) return null;
    const computerUse = found.config.id === COMPUTER_USE_MCP_SERVER_ID;
    if (computerUse && client.relaysMcpServer?.(params.threadId, found.config) !== true) return null;
    const decision = yield* this.#attention
      .awaitToolApproval(client, request, {
        requestId: request.id,
        agentId,
        threadId: this.#conversation.publicThreadId(agentId, params.threadId),
        turnId: params.turnId,
        kind: "permissions",
        command: null,
        cwd: null,
        reason: sourceText("status.agent.mcpToolCall", { tool: found.tool, name: found.config.name }),
        grantRoot: null,
        permissions: null,
      })
      .pipe(Effect.catch(() => Effect.succeed("cancel" as const)));
    if (decision !== "accept") return marionToolFailure(sourceText("error.agent.mcpToolDeclined"));
    const relayed =
      client.callRelayedMcpTool?.(params.threadId, found.config, found.tool, call.arguments) ?? Effect.succeed(null);
    const outcome = yield* Effect.result(
      relayed.pipe(
        Effect.flatMap((answer) =>
          answer
            ? Effect.succeed(answer)
            : computerUse
              ? Effect.succeed({ error: sourceText("error.backend.mcpServerStoppedDuringCall") })
              : servers.callTool(found.config, found.tool, call.arguments),
        ),
      ),
    ).pipe(Effect.raceFirst(requestAborted(request.signal)));
    if (Result.isFailure(outcome))
      return marionToolFailure(servers.redact(profileToolErrorMessage(outcome.failure.cause)));
    return "error" in outcome.success
      ? marionToolFailure(servers.redact(outcome.success.error))
      : mcpToolCallResponse(outcome.success.result);
  });

  #askUi(client: AgentClient, request: AppServerRequest, params: DynamicToolCallParams): void {
    const refuse = (message: string) => client.respond(request.id, marionToolFailure(message));
    const parsed = askUiToolSchema.safeParse(params.arguments);
    if (!parsed.success) {
      refuse(`${z.prettifyError(parsed.error)}\nCorrect the arguments and retry.`);
      return;
    }
    const spec = normalizeUiBlockSpec(parsed.data.block);
    const blockId = parsed.data.blockId ?? randomUUID();
    if (!spec || !isUiBlockId(blockId)) {
      refuse(
        "The block breaks a rule: ids and option labels must be unique, an id must not be botId or a similar name, and a value must be one of its options. Correct the block and retry.",
      );
      return;
    }
    this.#attention.surfaceUiBlock(client, request, { blockId, spec });
  }

  #locationTool(client: AgentClient, request: AppServerRequest, params: DynamicToolCallParams) {
    const agentId = this.#conversation.agentForThread(params.threadId);
    if (!agentId) throw new Error("The calling Marion Agent agent is unknown.");
    const parsed = requestLocationToolSchema.safeParse(params.arguments);
    if (!parsed.success) return marionToolFailure(`${z.prettifyError(parsed.error)}\nCorrect the arguments and retry.`);
    const threadId = this.#conversation.publicThreadId(agentId, params.threadId);
    if (this.#channels.store.channelForThread(threadId))
      return marionToolFailure(
        "request_location does not work in a channel, because all members read it. Ask the person for a place in your answer.",
      );
    const spec = locationFormSpec(parsed.data.reason);
    if (!spec) return marionToolFailure("Marion Agent could not show this card. Use a shorter reason and retry.");
    this.#attention.surfaceUiBlock(client, request, { blockId: randomUUID(), spec, location: true });
    return null;
  }

  readonly #apiKeyTool = Effect.fn("MarionToolRouter.apiKeyTool")(function* (
    this: MarionToolRouter,
    client: AgentClient,
    request: AppServerRequest,
    params: DynamicToolCallParams,
  ) {
    const agentId = this.#conversation.agentForThread(params.threadId);
    if (!agentId) throw new Error("The calling Marion Agent agent is unknown.");
    const apiKeys = this.#apiKeys;
    if (!apiKeys) return marionToolFailure("This Marion Agent server cannot save API keys.");
    if (this.#vaultItems) yield* this.#vaultItems.reload();
    const failed = (failure: { cause: unknown }) =>
      Effect.succeed(
        marionToolFailure(
          failure.cause instanceof Error ? failure.cause.message : sourceText("error.backend.apiKeySaveFailed"),
        ),
      );
    if (params.tool === "list_api_keys")
      return yield* apiKeys.list(agentId).pipe(
        Effect.map((keys) => marionToolResult({ keys })),
        Effect.catch((failure) =>
          Effect.sync(() => {
            logger.warn("Unable to list the saved API keys of an agent", { error: apiKeyFailureLog(failure) });
            return marionToolFailure(sourceText("error.backend.apiKeyListFailed"));
          }),
        ),
      );
    if (params.tool === "remove_api_key") {
      const parsed = removeApiKeyToolSchema.safeParse(params.arguments);
      if (!parsed.success)
        return marionToolFailure(`${z.prettifyError(parsed.error)}\nCorrect the arguments and retry.`);
      const { name } = parsed.data;
      return yield* apiKeys.remove(agentId, name).pipe(
        Effect.map((removed) => {
          if (removed) return marionToolResult({ status: "removed", name });
          if (this.#vaultItems?.apiKeys(agentId).some((key) => key.name === name))
            return marionToolFailure(
              `${name} is in the Vault, and other agents can use it. Only the user can delete it, in Server settings > Vault.`,
            );
          return marionToolResult({ status: "not_found", name });
        }),
        Effect.catch(failed),
      );
    }
    if (params.tool === "save_api_key") return yield* this.#saveApiKey(apiKeys, agentId, params);
    const parsed = requestApiKeyToolSchema.safeParse(params.arguments);
    if (!parsed.success) return marionToolFailure(`${z.prettifyError(parsed.error)}\nCorrect the arguments and retry.`);
    const vault = this.#vaultItems?.ready() === true;
    const spec = apiKeyFormSpec({ ...parsed.data, vault });
    if (!spec) return marionToolFailure("Marion Agent could not show this form. Use a shorter title and retry.");
    this.#attention.surfaceUiBlock(client, request, {
      blockId: randomUUID(),
      spec,
      apiKey: { name: parsed.data.name, vault },
    });
    return null;
  });

  readonly #saveApiKey = Effect.fn("MarionToolRouter.saveApiKey")(function* (
    this: MarionToolRouter,
    apiKeys: AgentApiKeys,
    agentId: string,
    params: DynamicToolCallParams,
  ) {
    const raw = secretKeyArgument.safeParse(params.arguments);
    if (raw.success) registerSecretValue(raw.data.key);
    const parsed = saveApiKeyToolSchema.safeParse(params.arguments);
    if (!parsed.success) return marionToolFailure(`${z.prettifyError(parsed.error)}\nCorrect the arguments and retry.`);
    const { name, key, notes } = parsed.data;
    const threadId = this.#conversation.publicThreadId(agentId, params.threadId);
    const channelId = this.#channels.store.channelForThread(threadId);
    if (channelId) {
      if (
        !(yield* this.#channels
          .localRequestHolds(channelId, agentId, params.turnId, key)
          .pipe(Effect.catch(() => Effect.succeed(false))))
      )
        return marionToolFailure(
          "In a channel, you can save only a key that this computer's user wrote in the request that started your task. Call request_api_key: the user types the key in a form.",
        );
      const existing = yield* Effect.result(apiKeys.list(agentId));
      if (Result.isFailure(existing) || existing.success.some((entry) => entry.name === name))
        return marionToolFailure(
          `In a channel, you can only add a key with a new name, and ${name} is saved already. Call request_api_key: the user types the new key in a form.`,
        );
    } else if (!this.#requestedByPerson(agentId, params.turnId, threadId))
      return marionToolFailure(
        "Only a person's message, in your Marion Agent chat or a thread they opened, can save a key to the Vault. Ask the user to add it in Server settings > Vault.",
      );
    const vault = this.#vaultItems;
    if (!vault?.ready()) return marionToolFailure(vaultClosedText(vault?.status()));
    const agentName = this.#store.list().find((candidate) => candidate.id === agentId)?.name;
    const saved = yield* Effect.result(vault.saveApiKey({ name, key, notes }, { id: agentId, name: agentName }, false));
    if (Result.isFailure(saved)) {
      const { cause } = saved.failure;
      logger.warn("Unable to save an API key in the Vault for an agent", { error: toLogValue(cause) });
      return marionToolFailure(
        cause instanceof Error && !("code" in cause) ? cause.message : sourceText("error.backend.apiKeySaveFailed"),
      );
    }
    this.postVaultNote(
      agentId,
      threadId,
      params.turnId,
      sourceText(saved.success.created ? "status.agent.vaultAdded" : "status.agent.vaultUpdated", {
        name: saved.success.name,
      }),
    );
    const removed = yield* Effect.result(apiKeys.remove(agentId, name));
    if (Result.isFailure(removed)) {
      logger.warn("Unable to delete an agent's own API key after a Vault save", {
        error: toLogValue(removed.failure.cause),
      });
      return marionToolFailure(
        `The Vault has ${name} now, but Marion Agent could not delete your own key with this name, which you still read first. Call remove_api_key name=${name}.`,
      );
    }
    const keys = yield* apiKeys.list(agentId).pipe(Effect.catch(() => Effect.succeed<SavedApiKey[]>([])));
    const path = keys.find((entry) => entry.name === name)?.path ?? null;
    const status = saved.success.created ? "added" : "updated";
    const apps = (this.#mcpServers?.list() ?? [])
      .filter((config) => config.transport === "stdio" && config.env.some((pair) => pair.key === name))
      .map((config) => config.name);
    if (apps.length === 0) return marionToolResult({ status, name, path });
    return marionToolResult({
      status,
      name,
      path,
      apps,
      next: `The MCP app ${apps.join(", ")} does not read the Vault: it keeps its own ${name}, and this save does not change it. Do not say that the app is fixed. Tell the user to change the key in the app: for a Marketplace app, open Marketplace, open the app, and click Change key; for a server that the user added, open Marketplace, Apps, open the server, click Edit, and change ${name} in its environment variables. A member who cannot change it asks the server owner.`,
    });
  });

  #acknowledgeRequest(client: AgentClient, request: AppServerRequest, params: DynamicToolCallParams): void {
    const refuse = (message: string) => client.respond(request.id, marionToolFailure(message));
    const agentId = this.#conversation.agentForThread(params.threadId);
    const agent = agentId ? this.#store.list().find((candidate) => candidate.id === agentId) : undefined;
    const defaults = this.#store.agentDefaults();
    if (!agent || !agentQuickAcknowledgementEnabled(agent, defaults)) {
      refuse("The user has not turned on the plan card for you. Start the work without it.");
      return;
    }
    const parsed = acknowledgeRequestToolSchema.safeParse(params.arguments);
    if (!parsed.success) {
      refuse(`${z.prettifyError(parsed.error)}\nCorrect the arguments and retry.`);
      return;
    }
    const { message, steps, startLabel, cancelLabel, alternativeLabel } = parsed.data;
    const spec = normalizeUiBlockSpec({
      type: "confirm",
      title: message,
      fields: steps.map((step) => ({ label: step.label, value: step.step })),
      actions: [
        { id: ACKNOWLEDGE_REQUEST_ACTIONS.start, label: startLabel, style: "primary" },
        ...(alternativeLabel ? [{ id: ACKNOWLEDGE_REQUEST_ACTIONS.alternative, label: alternativeLabel }] : []),
        { id: ACKNOWLEDGE_REQUEST_ACTIONS.cancel, label: cancelLabel, style: "ghost" },
      ],
    });
    if (!spec) {
      refuse("Each button needs a different label. Correct the labels and retry.");
      return;
    }
    this.#attention.surfaceUiBlock(
      client,
      request,
      { blockId: randomUUID(), spec },
      defaults.planStartAfterMs === null
        ? undefined
        : { actionId: ACKNOWLEDGE_REQUEST_ACTIONS.start, afterMs: defaults.planStartAfterMs },
    );
  }

  #ownerApproval(
    client: AgentClient,
    request: AppServerRequest,
    params: DynamicToolCallParams,
    senderAgentId: string,
    reason: string,
    keep?: { readonly reconciliation?: true; readonly dataAccess?: true },
  ) {
    return this.#attention.awaitToolApproval(
      client,
      request,
      {
        requestId: request.id,
        agentId: senderAgentId,
        threadId: this.#conversation.publicThreadId(senderAgentId, params.threadId),
        turnId: params.turnId,
        kind: "permissions",
        command: null,
        cwd: null,
        reason,
        grantRoot: null,
        permissions: null,
      },
      { ownerOnly: true, ...keep },
    );
  }

  #agentBrowserProfile(agent: AgentSummary) {
    const profiles = this.#browserProfiles()?.list().profiles;
    if (!profiles) return {};
    return {
      browserProfile: agentBrowserProfileView(agent, profiles),
      browserProfileNames: profiles.map((profile) => profile.name),
    };
  }

  #memoryEnabled(agentId: string): boolean {
    const agent = this.#hooks.listAgents().find((candidate) => candidate.id === agentId);
    return agent === undefined || agentMemoryEnabled(agent);
  }

  #permissionLevel(agent: AgentSummary): AgentPermissionLevel {
    return agentPermissionLevel({
      access: workspaceAccessEnforced(agent) ? "workspace" : "full",
      autoApprove: this.#approvalAutomation.autoApproves(agent.id),
    });
  }

  #settingForCaller(summary: SettingLinkSummary, callerId: string): SettingLinkSummary {
    if (summary.id !== "agent.access") return summary;
    const caller = this.#hooks.listAgents().find((candidate) => candidate.id === callerId);
    if (!caller) return summary;
    return agentAccessSummary(summary, agentPermissionLevels(caller.provider, this.#permissionLevel(caller)));
  }

  #requireAgent(agentId: string): AgentSummary {
    const agents = this.#hooks.listAgents();
    const agent = agents.find((candidate) => candidate.id === agentId);
    if (!agent) throw new Error(unknownAgentMessage(agentId, agents));
    return agent;
  }

  readonly #readAgent = Effect.fn("MarionToolRouter.readAgent")(function* (this: MarionToolRouter, agentId: string) {
    const agent = yield* toolStep(() => this.#requireAgent(agentId));
    const computerUse = agentComputerUseEnabled(agent);
    const mcpServers = agentMcpServers(this.#hooks.enabledMcpServers(agentId), computerUse);
    const computerUseReady = mcpServers.some((server) => server.id === COMPUTER_USE_MCP_SERVER_ID);
    const computerUseMissing =
      computerUse && !computerUseReady
        ? (this.#hooks.computerUseMissingPermissions?.() ?? []).map((id) => MAC_PERMISSION_NAMES[id])
        : [];
    let skills: unknown[] | undefined;
    let skillsError: string | undefined;
    const loaded = yield* Effect.result(
      Effect.gen({ self: this }, function* () {
        const tools = yield* toolStep(() => {
          if (!this.#localSkillTools) throw new Error("Skill tools are unavailable.");
          return this.#localSkillTools();
        });
        return (yield* tools.listInstalled(agent.id).pipe(toToolOperationFailed)).map((skill) => ({
          skillId: skill.skillId,
          name: skill.name,
          ...(skill.description ? { description: skill.description } : {}),
          origin: skill.origin ?? "marketplace",
          enabled: skill.enabled !== false,
          state: skill.state,
          installedVersion: skill.installedVersion,
          ...(skill.problem ? { problem: skill.problem } : {}),
        }));
      }),
    );
    if (Result.isSuccess(loaded)) skills = loaded.success;
    else {
      const error = loaded.failure.cause;
      skillsError = error instanceof Error ? error.message : String(error);
    }
    const access = workspaceAccessEnforced(agent) ? "workspace" : "full";
    const permissions = this.#permissionLevel(agent);
    return {
      id: agent.id,
      name: agent.name,
      title: agent.title,
      description: agent.description,
      provider: agent.provider,
      model: agent.model,
      ...agentReasoningEffort(
        agent,
        this.#hooks.agentModels({ provider: agent.provider, providerAccountId: agent.providerAccountId }),
      ),
      ...(agent.pendingRuntime ? { pendingRuntime: agent.pendingRuntime } : {}),
      ...effectiveRuntimeView(this.#hooks.resolvedRuntime(agent)),
      ...agentAccountSetup(agent),
      access,
      permissions,
      permissionLevels: agentPermissionLevels(agent.provider, permissions),
      computerUse,
      ...(computerUse ? { computerUseReady } : {}),
      ...(computerUseMissing.length > 0 ? { computerUseMissingPermissions: computerUseMissing } : {}),
      notifications: agent.notifications,
      ...this.#agentBrowserProfile(agent),
      ...(skills ? { skills } : { skillsError }),
      routines: this.#routines.list(agent.id).map((routine) => ({
        id: routine.id,
        name: routine.name,
        active: routine.active,
        schedule: routine.trigger.schedule,
        nextRunAt: routine.trigger.nextRunAt,
      })),
      mcpServers: mcpServers.map((server) => ({
        name: server.name,
        transport: server.transport,
      })),
    };
  });

  readonly #handleMarionTool = Effect.fn("MarionToolRouter.handleMarionTool")(function* (
    this: MarionToolRouter,
    client: AgentClient,
    request: AppServerRequest,
    params: DynamicToolCallParams,
  ) {
    const senderAgentId = this.#conversation.agentForThread(params.threadId);
    if (!senderAgentId) throw new Error("The sending Marion Agent agent is unknown.");
    const privacyRefusal = this.#privateChatRefusal(params, senderAgentId);
    if (privacyRefusal !== null) return marionToolFailure(privacyRefusal);

    if (LOCAL_SKILL_TOOL_DEFINITIONS.some((tool) => tool.name === params.tool)) {
      const reportFailure = (error: unknown) =>
        Effect.sync(() => {
          return {
            success: false,
            contentItems: [
              { type: "inputText", text: redactText(error instanceof Error ? error.message : String(error)) },
            ],
          };
        });
      return yield* Effect.gen({ self: this }, function* () {
        if (!this.#localSkillTools) throw new Error("Local skill tools are unavailable.");
        const result = marionToolResult(
          yield* runLocalSkillTool(
            this.#localSkillTools(),
            senderAgentId,
            params.tool,
            params.arguments,
            (agentId) => this.#requireAgent(agentId ?? senderAgentId).id,
            (event) => {
              const executionThreadId = this.#conversation.publicThreadId(senderAgentId, params.threadId);
              const snapshot = structuredClone(this.#conversation.ensureSnapshot(senderAgentId, executionThreadId));
              const message: ConversationMessage = {
                id: randomUUID(),
                turnId: params.turnId,
                author: "system",
                source: "system",
                status: "completed",
                createdAt: new Date().toISOString(),
                itemType: skillConversationEventItemType(event),
                text: redactText(event.skillName),
              };
              snapshot.messages.push(message);
              snapshot.revision = this.#store.database.persistConversationChanges({
                agentId: senderAgentId,
                threadId: executionThreadId,
                activeTurnId: snapshot.activeTurnId,
                changedMessages: [message],
                eventType: `skill.${event.action}`,
                detail: event,
              });
              const persisted = snapshot;
              this.#conversation.setSnapshot(senderAgentId, persisted);
              this.#conversation.publishConversation(persisted);
            },
            (query, skills) => this.#learning?.rankSkills(query, skills) ?? Effect.succeed([...skills]),
          ),
        );
        return {
          ...result,
          contentItems: result.contentItems.map((item) => ({ ...item, text: redactText(item.text) })),
        };
      }).pipe(
        Effect.catch((failure) => reportFailure(failure.cause)),
        Effect.catchDefect(reportFailure),
      );
    }

    const executionThreadId = this.#conversation.publicThreadId(senderAgentId, params.threadId);
    const channelId = this.#channels.store.channelForThread(executionThreadId);
    if (channelId && (params.tool.startsWith("channel_") || params.tool === "send_message")) {
      if (params.tool === "send_message") throw new Error("Use channel_assign or channel_transfer for channel work.");
      return marionToolResult(
        yield* this.#channels.tool(
          channelId,
          senderAgentId,
          params.turnId,
          params.callId,
          params.tool,
          params.arguments,
        ),
      );
    }
    if (params.tool.startsWith("channel_")) {
      return {
        success: false,
        contentItems: [
          {
            type: "inputText",
            text: "This chat has no active channel assignment. Channel tools work only inside a channel task. To give work to a channel from this chat, use marion.list_channels and marion.send_to_channel. Use marion.send_message for direct teammate work.",
          },
        ],
      };
    }

    if (params.tool === "list_channels") {
      const args = listChannelsToolSchema.parse(params.arguments ?? {}, { reportInput: true });
      const locked = lockedAgentIds(senderAgentId, this.#hooks.listAgents());
      return marionToolResult({
        channels: this.#channels
          .handoffTargets(args.archived === true)
          .filter((channel) => !channel.members.some((member) => locked.has(member.agentId)))
          .map((channel) => ({ ...channel, instructions: listedDescription(channel.instructions) })),
      });
    }
    if (CHANNEL_AGENT_TOOL_NAMES.has(params.tool)) {
      if (channelId) {
        if (!(yield* this.#channels.requestedByLocalPerson(channelId, senderAgentId, params.turnId)))
          return marionToolFailure(CHANNEL_AGENT_TOOL_NEEDS_LOCAL_PERSON);
      } else if (!this.#requestedByPerson(senderAgentId, params.turnId, executionThreadId))
        return marionToolFailure(
          "Only a person's message, in your Marion Agent chat or a thread they opened, can create or change a channel. Ask the user to request it there.",
        );
      return yield* handleChannelAgentTool(params, senderAgentId, {
        channels: this.#channels,
        listAgents: () => this.#hooks.listAgents(),
        decodeAvatar: this.#avatarDecoder,
        taskChannelId: channelId,
      });
    }
    if (params.tool === "send_to_channel") {
      if (channelId) return marionToolFailure("Use channel_assign or channel_transfer for channel work.");
      const args = sendToChannelToolSchema.parse(params.arguments, { reportInput: true });
      const senderTaskId = this.#tasks.taskForThread(executionThreadId);
      const channel = yield* this.#channels.handoff({
        operationId: toolCallIdempotencyKey(params),
        channelId: args.channelId,
        senderAgentId,
        ...(senderTaskId ? { senderTaskId } : {}),
        text: args.text,
        recipientAgentIds: args.recipientAgentIds ?? [],
        sourcePaths: args.paths ?? [],
      });
      return marionToolResult({
        status: "posted",
        channel: { id: channel.id, name: channel.name },
        next: "The channel members work on it in the channel, and each member that takes it sends its result back here in a later turn. Do not do the work here and do not wait: tell the user where it went, then end your turn.",
      });
    }

    if (params.tool === "html_preview") {
      return yield* this.#previewVisual(params);
    }

    if (params.tool === "html_render") {
      return yield* this.#renderVisual(params, senderAgentId, executionThreadId);
    }

    if (params.tool === "set_backdrop") {
      return yield* this.#setBackdrop(params, senderAgentId, executionThreadId);
    }

    if (params.tool === "web_search") {
      const args = webSearchToolSchema.parse(params.arguments ?? {}, { reportInput: true });
      const answer = yield* this.#hooks.searchWeb(senderAgentId, args.query);
      return { success: true, contentItems: [{ type: "inputText", text: answer }] };
    }

    if (params.tool === "ask_council") {
      const args = askCouncilToolSchema.parse(params.arguments ?? {}, { reportInput: true });
      const report = yield* this.#hooks.askCouncil(senderAgentId, args, (run) =>
        this.#showWorkRun(senderAgentId, executionThreadId, params.turnId, run),
      );
      return { success: true, contentItems: [{ type: "inputText", text: report }] };
    }

    if (params.tool === "read_video") {
      return yield* this.#readVideo(params);
    }

    if (params.tool === "read_image") {
      return yield* this.#readImage(senderAgentId, params);
    }

    if (params.tool === "attach_files_to_response") {
      const args = params.arguments;
      if (!isRecord(args) || !Array.isArray(args.paths)) throw new Error("paths must be an array of local files.");
      if (
        args.paths.length === 0 ||
        !args.paths.every((path) => isString(path) && path.trim().length > 0 && path.length <= INPUT_LIMITS.path)
      ) {
        throw new Error("paths must contain at least 1 valid local file path.");
      }
      if (args.folder !== undefined && !isString(args.folder)) throw new Error("folder must be a string.");

      const messageId = responseAttachmentMessageId(params.threadId, params.turnId, params.callId);
      return yield* this.#attachments.attachFiles(senderAgentId, params, args.paths, messageId, args.folder);
    }

    if (params.tool === "list_library_folders") {
      const args = listLibraryFoldersToolSchema.parse(params.arguments ?? {}, { reportInput: true });
      const libraryFolders = this.#libraryFolders;
      if (!libraryFolders) return marionToolFailure("Library folders are not available on this Marion Agent.");
      const storedFiles = this.#mailbox.listStoredFiles();
      const fileAgents = yield* libraryFileAgents(libraryFolders, storedFiles);
      const fileWorkflows = yield* libraryFileWorkflows(libraryFolders, storedFiles);
      return marionToolResult(
        listLibraryFolders(
          libraryFolders.getSnapshot(),
          storedFiles,
          fileAgents,
          fileWorkflows,
          senderAgentId,
          args.folder,
        ),
      );
    }

    if (params.tool === "organize_library") {
      const args = organizeLibraryToolSchema.parse(params.arguments ?? {}, { reportInput: true });
      const libraryFolders = this.#libraryFolders;
      if (!libraryFolders) return marionToolFailure("Library folders are not available on this Marion Agent.");
      return marionToolResult(
        yield* organizeLibrary(libraryFolders, senderAgentId, args, this.#mailbox.listStoredFiles()),
      );
    }

    if (params.tool === "list_agents") {
      const messagesFrom = new Set(
        (listAgentsToolSchema.parse(params.arguments ?? {}).messagesFrom ?? []).map((name) =>
          name.replace(/^@/u, "").trim().toLowerCase(),
        ),
      );
      const unresolved = new Set(this.#mailbox.unresolvedDeliveries().map(({ delivery }) => delivery.recipientAgentId));
      const openWaits = this.#waits.countByAgent();
      const requesterIds = this.#memberRequesters(senderAgentId, params.turnId);
      const agents = this.#reachableAgents(senderAgentId, requesterIds).map((agent) => {
        const deliveries = this.#mailbox.listQueue(agent.id).deliveries;
        const queuedMessages = deliveries.filter((delivery) => delivery.status === "queued").length;
        const working = this.#hooks.runsTurn(agent.id) || unresolved.has(agent.id);
        const activeTurnId =
          this.#conversation.workingSnapshot(agent.id)?.activeTurnId ??
          this.#conversation.workingChannelSnapshots(agent.id).find((snapshot) => snapshot.activeTurnId)
            ?.activeTurnId ??
          null;
        const { startedAt, lastEventAt } = this.#hooks.turnActivity(agent.id, activeTurnId);
        const waitingFor = working ? this.#attention.waitsFor(agent.id) : [];
        const lastActivity = deliveries.reduce(
          (latest, delivery) => Math.max(latest, Date.parse(delivery.createdAt) || 0),
          Math.max(lastEventAt ?? 0, startedAt ?? 0),
        );
        const excerpt =
          messagesFrom.has(agent.name.toLowerCase()) || messagesFrom.has(agent.id.toLowerCase())
            ? { lastMessage: this.#hooks.redactMcpForAgent(agent.preview).slice(0, TEAM_MESSAGE_EXCERPT) }
            : {};
        return {
          id: agent.id,
          name: agent.name,
          title: agent.title,
          description: listedDescription(agent.description),
          ...(agent.executive ? { executive: true } : {}),
          provider: agent.provider,
          model: agent.model,
          state:
            waitingFor.includes("approval") || waitingFor.includes("answer")
              ? "waiting on owner"
              : working
                ? "working"
                : "idle",
          ...excerpt,
          status: working ? "working" : queuedMessages > 0 ? "queued" : "ready",
          queuedMessages,
          ...(working && startedAt !== null ? { turnStartedAt: new Date(startedAt).toISOString() } : {}),
          ...(waitingFor.length > 0 ? { waitingFor } : {}),
          ...(lastActivity > 0 ? { lastActivityAt: new Date(lastActivity).toISOString() } : {}),
          ...(openWaits.has(agent.id) ? { openWaits: openWaits.get(agent.id) } : {}),
        };
      });
      return marionToolResult({ agents });
    }

    if (params.tool === "list_models") {
      const args = listModelsToolSchema.parse(params.arguments ?? {});
      const payload = listModelsPayload(
        this.#hooks.listModels(),
        this.#hooks.preferredProvider(),
        this.#hooks.providerAccounts,
        this.#hooks.providerStatuses(),
        {
          provider: args.provider,
          query: args.query,
          inUse: this.#hooks
            .listAgents()
            .flatMap((agent) => [
              { provider: agent.provider, model: agent.model },
              ...(agent.backupModels?.order ?? []),
              ...(agent.pendingRuntime ? [agent.pendingRuntime] : []),
              ...(agent.usageLimitReturn ? [agent.usageLimitReturn] : []),
            ]),
          customEndpoints: this.#hooks.customEndpoints(),
          hiddenModels: (provider) => this.#hooks.hiddenModels?.(provider),
        },
      );
      return { success: true, contentItems: [{ type: "inputText", text: redactText(JSON.stringify(payload)) }] };
    }

    if (params.tool === "interrupt_agent")
      return yield* this.#interruptTool.handle(
        params,
        senderAgentId,
        this.#memberRequesters(senderAgentId, params.turnId),
      );

    if (params.tool === "read_agent") {
      const args = readAgentToolSchema.parse(params.arguments ?? {});
      const payload = yield* this.#readAgent(args.agentId ?? senderAgentId);
      return { success: true, contentItems: [{ type: "inputText", text: redactText(JSON.stringify(payload)) }] };
    }

    if (params.tool === "create_agent") return yield* this.#createAgent(params, senderAgentId);

    if (params.tool === "update_profile") return yield* this.#updateProfile(params, senderAgentId);

    if (params.tool === "update_agents") return yield* handleUpdateAgentsTool(params, senderAgentId, this.#hooks);

    if (params.tool === "model_defaults") return yield* handleModelDefaultsTool(params, senderAgentId, this.#hooks);

    if (params.tool === "start_new_chat") {
      const agent = this.#store.list().find((candidate) => candidate.id === senderAgentId);
      if (!agent || !agentNewChatAllowed(agent, this.#store.agentDefaults(), this.#approvalAutomation.fullAccess()))
        return marionToolFailure(
          "The user has not allowed you to start a new chat. Ask the user to allow it in your settings, or to start a new chat there.",
        );
      if (agent.threadId !== this.#conversation.publicThreadId(senderAgentId, params.threadId))
        return marionToolFailure("You can start a new chat only from your own chat, not from a task or a channel.");
      this.#hooks.requestNewChat(senderAgentId);
      return marionToolResult({
        status: "requested",
        note: "The new chat starts when this turn ends, your background subagents and commands finish, and your queue is empty. A queued message that runs first ends the request. When only routine runs wait and no background work runs, the new chat starts before them; otherwise a routine run also ends the request. Finish your answer now.",
      });
    }

    if (params.tool === ROUTINE_NO_UPDATE_TOOL) {
      const channelRun = channelId
        ? yield* this.#channels
            .routineRunPart(channelId, senderAgentId, params.turnId)
            .pipe(Effect.catch(() => Effect.succeed(null)))
        : null;
      if (channelRun?.part === "member")
        return marionToolFailure(
          "In a channel routine run, only the owner of the request can end the run with nothing to report. Give your result as usual.",
        );
      const shownToOwner = channelRun?.part === "owner" && !channelRun.quiet;
      const pausedTurn = this.#routineRunTurns.get(params.turnId);
      if (!shownToOwner && pausedTurn !== undefined && pausedTurn.paused.length > 0) {
        const results = pausedTurn.paused.map((pause) => this.#routines.resumeAfterRunPause(pause, params));
        const stillPaused = pausedTurn.paused.filter((pause) =>
          this.#routines.listFor(pause.agentId).some((routine) => routine.id === pause.routineId && !routine.active),
        );
        this.#noteRoutineRunTurn(params.turnId, { ended: pausedTurn.ended, paused: stillPaused });
        return marionToolFailure(
          stillPaused.length > 0
            ? "You paused this routine, and it stays paused. Give a short report that says that the routine is paused, and that the user can turn it on again."
            : `Nothing to report is not a stop condition${results.includes("resumed") ? ", so this routine is on again" : ""}. When the task says to stop this routine now, pause it again and give a short report that says that it stopped and why. Otherwise call this tool again.`,
        );
      }
      const outcome = shownToOwner
        ? "shown"
        : this.#hooks.requestNoUpdate(senderAgentId, executionThreadId, params.turnId, channelRun?.part === "owner");
      if (outcome === null)
        return marionToolFailure(
          "Use this tool only in a routine run, for a teammate's message (an update that wants no answer, or a request after your reply to it), or when your background work wakes you again after your report. Give your answer as usual.",
        );
      if (outcome === "unanswered")
        return marionToolFailure(
          "Send your result to the teammate who asked with marion.send_message first, then call this tool again.",
        );
      if (
        outcome === "quiet" &&
        this.#mailbox
          .findDeliveriesByTurn(senderAgentId, params.turnId)
          .some(({ delivery }) => delivery.sender.kind === "routine")
      )
        this.#endRoutineRunTurn(params, "quiet");
      return marionToolResult(
        outcome === "quiet"
          ? {
              status: "quiet",
              note: client.provider === "antigravity" && channelRun === null ? QUIET_MARKER_NOTE : QUIET_NOTE,
            }
          : { status: "shown", note: "Someone waits for this answer. Report the result as usual." },
      );
    }

    if (params.tool === ROUTINE_REPORT_FAILURE_TOOL) {
      const { reason } = routineReportFailureToolSchema.parse(params.arguments ?? {});
      const channelRun = channelId
        ? // A turn with no active assignment, such as one that the provider started itself, has no run.
          yield* this.#channels
            .routineRunPart(channelId, senderAgentId, params.turnId)
            .pipe(Effect.catch(() => Effect.succeed(null)))
        : null;
      if (channelRun?.part === "member")
        return marionToolFailure(
          "In a channel routine run, only the owner of the request can end the run as failed. Say in your result that the task could not be done, and why.",
        );
      if (!this.#hooks.reportRoutineFailure(senderAgentId, params.turnId, reason, channelRun?.part === "owner"))
        return marionToolFailure("Use this tool only in a routine run.");
      const results = this.#endRoutineRunTurn(params, "failed");
      return marionToolResult({
        status: "failed",
        note: results.includes("failed")
          ? "This run ends as failed. Marion Agent could not turn the routine on again, so it stays paused. Tell the user that the routine is paused and that they can turn it on again."
          : results.includes("resumed")
            ? "This run ends as failed. A failed run does not stop its routine, so the routine is on again. Give your answer as usual."
            : "This run ends as failed. Give your answer as usual.",
      });
    }

    const sidebarResult = yield* handleSidebarTool(
      params.tool,
      params.arguments,
      this.#sidebarLayout,
      () => new Set(this.#hooks.listAgents().map((agent) => agent.id)),
      () => new Set(this.#channels.store.ids()),
      (layout) => privateChatLayout(layout, senderAgentId, this.#hooks.listAgents()),
    );
    if (sidebarResult) return sidebarResult;

    const runPause = this.#runRoutinePause(params, senderAgentId);
    const runTurn = this.#routineRunTurns.get(params.turnId);
    if (runPause !== null && runTurn?.ended)
      return marionToolFailure(
        runTurn.ended === "failed"
          ? "This run reported that the task could not be done. A failure is not a stop condition, so this routine stays on. Give your answer as usual."
          : "This run ended with nothing to report. Nothing to report is not a stop condition, so this routine stays on. This is not a failure: do not report one. End your turn now.",
      );
    const routineResult = yield* this.#routines.handleTool(params, senderAgentId, () =>
      this.#requestedByPerson(senderAgentId, params.turnId, executionThreadId),
    );
    const pausedRoutine =
      runPause !== null && routineResult?.success
        ? this.#routines.listFor(runPause.agentId).find((routine) => routine.id === runPause.routineId)
        : undefined;
    if (runPause !== null && pausedRoutine) {
      const { scheduledFor, ...pause } = runPause;
      this.#noteRoutineRunTurn(params.turnId, {
        ended: null,
        paused: [...(runTurn?.paused ?? []), { ...pause, updatedAt: pausedRoutine.updatedAt }],
      });
      if (!pausedRoutine.active) this.#routines.notePausedByRun(pause.agentId, pause.routineId, scheduledFor);
    }
    if (routineResult) return routineResult;

    const flowResult = yield* handleRoutineFlowTool(
      params.tool,
      params.arguments,
      senderAgentId,
      this.#routineFlowTools?.() ?? null,
      new Set(this.#hooks.listAgents().map((agent) => agent.id)),
    );
    if (flowResult) return flowResult;

    if (MISSION_TOOL_NAMES.has(params.tool)) {
      if (this.#fromRemoteMember(senderAgentId, params.turnId))
        return marionToolFailure("A team member's message cannot change a mission.");
      const missionResult = yield* handleMissionTool(params.tool, params.arguments, this.#missions(), senderAgentId);
      if (missionResult) return missionResult;
    }

    if (CRM_TOOL_NAMES.has(params.tool)) {
      if (this.#fromRemoteMember(senderAgentId, params.turnId))
        return marionToolFailure("A team member's message cannot use the CRM. Ask the member to use the CRM page.");
      if (this.#crmAgentVisibleToMembers(senderAgentId))
        return marionToolFailure(
          "Team members can see this agent, so it cannot use the CRM. Ask an owner or admin to set this agent to No access for Everyone and for each role, in the server's Roles settings.",
        );
      if (this.#channels.store.channelForThread(executionThreadId))
        return marionToolFailure("The CRM does not work in a channel. Use it in your own Marion Agent chat.");
      const crmResult = yield* handleCrmTool(
        params.tool,
        params.arguments,
        this.#crm(),
        senderAgentId,
        this.#conversation.publicThreadId(senderAgentId, params.threadId),
        (text) => this.#hooks.redactMcp(text),
      );
      if (crmResult) return crmResult;
    }

    const askAccess = (data: AccessAsk["data"], reason: string, grant: AccessAsk["grant"]) =>
      this.#accessAsks.ask({
        agentId: senderAgentId,
        turnId: params.turnId,
        data,
        card: () => this.#ownerApproval(client, request, params, senderAgentId, reason, { dataAccess: true }),
        grant,
      });

    const privateCaller = () =>
      gmailCaller(
        { agentId: senderAgentId, turnId: params.turnId, threadId: executionThreadId },
        {
          mailbox: this.#mailbox,
          remotePerson: (personId) => this.#channels.hooks.remotePerson?.(personId) ?? false,
          inChannel: (threadId) => this.#channels.store.channelForThread(threadId) !== null,
          outsideThread: (threadId) => this.#tasks.outsideChat(threadId),
        },
      );

    if (params.tool === MAC_STEP_TOOL)
      return yield* handleMacStepTool(params.arguments, privateCaller(), {
        agentName: this.#requireAgent(senderAgentId).name,
        threadId: executionThreadId,
      });

    if (GMAIL_TOOL_NAMES.has(params.tool)) {
      const gmailResult = yield* handleGmailTool(
        params.tool,
        params.arguments,
        this.#gmail(),
        privateCaller(),
        (text) => this.#hooks.redactMcpForAgent(text),
        this.#askedByOwner(senderAgentId, params.turnId, executionThreadId)
          ? () => {
              const gmail = this.#gmail();
              return askAccess(
                "gmail",
                sourceText("status.agent.allowGmail", {
                  agent: this.#requireAgent(senderAgentId).name,
                  accounts: (gmail?.status().accounts ?? []).map((account) => account.address).join(", "),
                }),
                () => gmail?.allowAgent(senderAgentId) ?? Effect.fail("closed"),
              );
            }
          : null,
      );
      if (gmailResult) return gmailResult;
    }

    if (BILLING_TOOL_NAMES.has(params.tool)) {
      const billingResult = yield* handleBillingTool(
        params.tool,
        params.arguments,
        this.#billing(),
        {
          agentId: senderAgentId,
          fromMember: this.#fromRemoteMember(senderAgentId, params.turnId),
          inChannel: this.#channels.store.channelForThread(executionThreadId) !== null,
          askedByPerson: this.#askedByOwner(senderAgentId, params.turnId, executionThreadId),
        },
        (text) => this.#hooks.redactMcp(text),
        () =>
          askAccess(
            "billing",
            sourceText("status.agent.allowBilling", { agent: this.#requireAgent(senderAgentId).name }),
            () => this.#billing()?.allow(senderAgentId) ?? Effect.fail("closed"),
          ),
      );
      if (billingResult) return billingResult;
    }

    if (params.tool === WORKFLOW_ANSWER_TOOL)
      return yield* handleWorkflowAnswerTool(
        params.arguments,
        this.#workflowTools?.() ?? null,
        this.#mailbox.findDeliveriesByTurn(senderAgentId, params.turnId).map(({ delivery }) => delivery.id),
      );

    if (
      WORKFLOW_CHANGE_TOOL_NAMES.has(params.tool) &&
      !this.#requestedByPerson(senderAgentId, params.turnId, executionThreadId)
    )
      return marionToolFailure(
        this.#fromRemoteMember(senderAgentId, params.turnId)
          ? "Only a person's message, in your Marion Agent chat or a thread they opened, can change, delete or run a workflow. A team member's message cannot. Do not retry: ask the member to use Workflows."
          : "Only a person's message, in your Marion Agent chat or a thread they opened, can change, delete or run a workflow. This turn did not start with one, and an answer to ask_user or ask_ui does not change that. Do not retry in this turn: ask the user to send the request there as a new message.",
      );
    if (WORKFLOW_TOOL_NAMES.has(params.tool) && this.#fromRemoteMember(senderAgentId, params.turnId))
      return marionToolFailure("A team member's message cannot read workflows. Ask the member to use Workflows.");
    if (WORKFLOW_TOOL_NAMES.has(params.tool)) {
      const workflowResult = yield* handleWorkflowTool(
        params.tool,
        params.arguments,
        this.#workflowTools?.() ?? null,
        senderAgentId,
        `${params.threadId}:${params.turnId}:${params.callId}`,
        new Set(this.#hooks.listAgents().map((agent) => agent.id)),
        this.#chosenTimezone?.() ?? this.#routines.turnSenderTimezone(senderAgentId, params.turnId),
        (title) =>
          this.#attention
            .awaitToolApproval(
              client,
              request,
              {
                requestId: request.id,
                agentId: senderAgentId,
                threadId: this.#conversation.publicThreadId(senderAgentId, params.threadId),
                turnId: params.turnId,
                kind: "permissions",
                command: null,
                cwd: null,
                reason: sourceText("status.agent.workflowDelete", { title }),
                grantRoot: null,
                permissions: null,
              },
              { alwaysAsk: true },
            )
            .pipe(
              Effect.map((decision) => decision === "accept"),
              toToolOperationFailed,
            ),
      );
      if (workflowResult) return workflowResult;
    }

    if (!channelId || !this.#channels.store.exists(channelId) || !this.#channels.store.get(channelId).isolated) {
      const learned = yield* handleLearningTool(params, senderAgentId, this.#learning);
      if (learned) return learned;
    }

    if (isUniversalTeamToolCall(params)) {
      const universal = yield* handleUniversalTeamTool(params, senderAgentId, this.#universalTeam);
      if (universal) return universal;
    }

    if (
      params.tool === "remember" &&
      channelId &&
      this.#channels.store.exists(channelId) &&
      this.#channels.store.get(channelId).isolated
    ) {
      const args = isRecord(params.arguments) ? params.arguments : {};
      if (args.memoryId !== undefined)
        return marionToolFailure(
          "This channel is isolated, so a memory from it cannot change your own memories. Save the corrected fact without memoryId: it becomes a channel memory.",
        );
      const result = yield* this.#channels.tool(
        channelId,
        senderAgentId,
        params.turnId,
        params.callId,
        "channel_remember",
        { text: args.text },
      );
      return marionToolResult(
        isRecord(result) && result.accepted === true
          ? {
              status: "saved",
              savedAs: "channel memory",
              note: "This channel is isolated: the members of this channel see the memory here, and your other chats do not.",
            }
          : result,
      );
    }

    if (AGENT_MEMORY_TOOLS.has(params.tool) && !this.#memoryEnabled(senderAgentId))
      return marionToolFailure(
        "Marion Agent memory is off for you, so this tool does not work. Use a connected memory app instead, or tell the user that they can turn on Marion Agent memory in your settings.",
      );
    if (params.tool === "search_memories" && this.#learning && isRecord(params.arguments)) {
      const query = params.arguments.query;
      if (typeof query === "string" && query.trim()) yield* this.#learning.prepareQuery(query);
    }
    const memoryResult = this.#memories.handleTool(
      params,
      senderAgentId,
      this.#hooks.redactMcpForAgent,
      this.#hooks.turnUnfinished(params.turnId),
    );
    if (memoryResult) return memoryResult;

    const callerThreadId = this.#conversation.publicThreadId(senderAgentId, params.threadId);
    const callerTaskId = this.#tasks.taskForThread(callerThreadId);
    const caller = {
      agentId: senderAgentId,
      inExecutionThread:
        this.#conversation.isExecutionThread(callerThreadId) &&
        !(callerTaskId !== null && this.#tasks.isRoutineThread(callerTaskId)),
      requesterIds: this.#memberRequesters(senderAgentId, params.turnId),
    };
    const waitResult = this.#waits.handleTool(params, {
      agentId: senderAgentId,
      inExecutionThread:
        caller.inExecutionThread && !(callerTaskId !== null && this.#tasks.isSideThread(senderAgentId, callerTaskId)),
    });
    if (waitResult) return waitResult;

    const taskResult = yield* this.#tasks.handleTool(params, caller);
    if (taskResult?.success) this.#hooks.startedTask(params.turnId);
    if (taskResult) return taskResult;

    const tableResult = yield* handleDataTool(params.tool, params.arguments, senderAgentId, this.#tables);
    if (tableResult) return tableResult;

    if (params.tool === "suggest_marketplace_app") {
      const args = params.arguments;
      if (!isRecord(args) || !isString(args.app)) throw new Error("app must be a Marketplace app slug.");
      if (!MARKETPLACE_APP_IDS.includes(args.app)) {
        return marionToolResult({
          status: "not_found",
          app: args.app,
          apps: MARKETPLACE_APP_IDS,
          next: "Marketplace has no app with this name. Call this again only with a listed name for the same service, such as brave-search for Brave. Otherwise say that Marketplace has no app for it, and do not mention a card or an install.",
        });
      }
      if (args.app === "github" && this.#githubConnected())
        return marionToolResult({
          status: "connected",
          app: args.app,
          next: 'GitHub is already connected for every agent of this server, so no card shows. Do not ask the user to connect it again. Use the GitHub MCP tools; when they are not in your tool list, search your tools for github, or use gh and git, which this connection signs in. When GitHub refuses access to a repository (HTTP 403, "Resource not accessible by integration", "Write access to repository not granted", or "Not Found" for a repository that exists, but not a rate limit), the MarionGit app is not installed on it or does not have the permission. Then tell the user: in Marion Agent, open Marketplace > Apps > GitHub > Choose repositories, install MarionGit on the owner of the repository and select it, then send the request again. To create repositories, an owner of the account also approves the permission request of MarionGit on GitHub, in Settings > Applications > Installed GitHub Apps (for an organization, in its settings). Do not try another credential. When something else fails, tell the user in one sentence.',
        });
      if (isPasswordManagerId(args.app) && this.#passwordManagerConnected(args.app)) {
        const name = PASSWORD_MANAGER_BRANDS[args.app];
        return marionToolResult({
          status: "connected",
          app: args.app,
          next: `${name} is already connected on this server, so no card shows. Do not ask the user to connect it again. ${name} has no tools of its own: it shares the logins that the user gave Marion Agent. On a sign-in page in the Marion Agent browser, call marion_browser.list_logins for the tab and sign in with a login that fits, with submit_secret and its loginId; search your tools for list_logins when it is not in your tool list. When no login fits, tell the user to add that login in ${name} to the items that they share with Marion Agent.`,
        });
      }
      const gmailApp = args.app === "gmail" ? gmailAppAnswer(this.#gmail(), senderAgentId) : null;
      if (gmailApp?.status === "connected") return marionToolResult({ app: args.app, ...gmailApp });
      const appId = args.app;
      const suggestCard = () =>
        this.#postSystemCard(senderAgentId, executionThreadId, params.turnId, {
          itemType: marketplaceSuggestionItemType({ appId }),
          text: sourceText("status.agent.marketplaceSuggested", { app: appId }),
          eventType: "marketplace.suggested",
          detail: { appId },
        });
      const installed = this.#marketplaceAppServer(args.app);
      if (installed && this.#mcpServers)
        return yield* marketplaceAppStatus(this.#mcpServers, installed, (config) =>
          toolStep(() => this.#postMcpSignInCard(senderAgentId, executionThreadId, params.turnId, config)),
        );
      if (this.#servesTeammateRequest(senderAgentId, params.turnId, executionThreadId))
        return marionToolResult({
          status: "ask_requester",
          app: args.app,
          next: `In this turn you answer a teammate, not the user, so the user does not read your chat and no card shows. Do not say that a card is in the chat. When you can do the task now another way, do it. Otherwise end your answer: tell the teammate that the user must connect the app, and that the teammate calls marion.suggest_marketplace_app with app ${args.app} in its own chat, where the user sees the card.`,
        });
      suggestCard();
      return marionToolResult({
        status: "suggested",
        app: args.app,
        next:
          gmailApp?.next ??
          (args.app === "github"
            ? "The card is in the chat. When you can do the task now another way, such as with gh, git, or public pages, do it, and tell the user in one sentence that connecting GitHub in Marketplace > Apps > GitHub also signs in gh and git. Otherwise end your answer: tell the user to connect GitHub there."
            : "The card is in the chat. When you can do the task now another way, such as with web search, the shell, or the browser, do it, and mention the card in one sentence. Otherwise end your answer: tell the user to connect the app with the card or in Marketplace, on the Apps tab, so that every agent can use it directly; you have no tools for it until then."),
      });
    }

    if (params.tool === "show_setting") {
      const args = params.arguments;
      if (!isRecord(args) || !isString(args.setting)) throw new Error("setting must be a setting id or words.");
      const setting = args.setting.trim();
      if (!isSettingLinkId(setting)) {
        const matches = searchSettingLinks(setting).map((match) => this.#settingForCaller(match, senderAgentId));
        const serverPlaces = searchServerPlaces(setting);
        const chatPlaces = searchChatPlaces(setting);
        const found = matches.length > 0 || serverPlaces.length > 0 || chatPlaces.length > 0;
        const apps =
          "An app in Marketplace, such as Telegram, Slack or Notion, is not a setting: for one, call suggest_marketplace_app with its id.";
        return marionToolResult({
          status: found ? "matches" : "not_found",
          matches,
          ...(serverPlaces.length > 0 ? { serverPlaces } : {}),
          ...(chatPlaces.length > 0 ? { chatPlaces } : {}),
          next: found
            ? [
                matches.length > 0
                  ? "No card shows yet. Choose the one setting that does what the user wants and call show_setting again with its id."
                  : "",
                serverPlaces.length > 0
                  ? "A server place has no id and no card: when it fits, give the user its steps in words, and say who can do it."
                  : "",
                chatPlaces.length > 0
                  ? "A chat place is a feature of the chat itself, with no id and no card: when it fits, tell the user in words where it is and what it does."
                  : "",
                apps,
                "When none fits, try other English words once, then say that you found no setting for it.",
              ]
                .filter(Boolean)
                .join(" ")
            : `No setting matches. ${apps} For a setting, try other English words once, such as the name of the feature. Otherwise say that you found no setting for it.`,
        });
      }
      const shown = this.#settingForCaller(settingLinkSummary(setting), senderAgentId);
      this.#postSystemCard(senderAgentId, executionThreadId, params.turnId, {
        itemType: settingLinkItemType(setting),
        text: sourceText("status.agent.settingShown", { setting: shown.title }),
        eventType: "setting.shown",
        detail: { settingId: setting },
      });
      return marionToolResult({
        status: "shown",
        setting: shown,
        next:
          setting === "usage.billing"
            ? "The card is in the chat. On the Marion Agent desktop app, its Open button shows Usage > Billing. In one or two sentences, tell the user what to connect or check there, and to tell you when it is done; then call marion.billing_read again. Never ask for a key or a password in the chat. Do not describe the card."
            : setting === "credits.explainer"
              ? "The card is in the chat. Its Open button shows a short explainer of Marion Agent credits, on the desktop app and the web client. In one or two sentences, answer the user's question about credits. Do not describe the card."
              : SETTING_LINK_SCOPES[setting] !== "agent"
                ? "The card is in the chat. On the Marion Agent desktop app, its Open button shows the row in Marion Agent Settings of the computer that shows the chat; the web client shows only where it is. In one or two sentences, tell the user what the setting does and what to choose there. Do not describe the card."
                : this.#channels.store.channelForThread(executionThreadId)
                  ? "The card is in the channel. In a channel it has no Open button: the user opens the row in your agent settings from their own chat with you. In one or two sentences, tell the user what the setting does and what to choose there. Do not describe the card."
                  : "The card is in the chat. Its Open button shows the row in your agent settings in the side panel. In one or two sentences, tell the user what the setting does and what to choose there. Do not describe the card.",
      });
    }

    if (params.tool === "set_browser_profile")
      return yield* handleSetBrowserProfileTool(params, {
        listAgents: () => this.#hooks.listAgents(),
        profiles: this.#browserProfiles(),
        requestedByPerson: this.#requestedByPerson(senderAgentId, params.turnId, params.threadId),
        requestersCanAdminister: this.#turnRequesters(senderAgentId, params.turnId).every((personId) =>
          this.#personCanAdminister(personId),
        ),
        approve: (reason) => this.#ownerApproval(client, request, params, senderAgentId, reason),
        redactMcp: (text) => this.#hooks.redactMcp(text),
      });

    if (params.tool === "set_commit_co_author") {
      const setCommitCoAuthor = this.#setCommitCoAuthor;
      if (!setCommitCoAuthor) return marionToolFailure(sourceText("error.agent.toolRequestInvalid"));
      return yield* handleSetCommitCoAuthorTool(params, {
        current: () => this.#store.agentDefaults().commitCoAuthor,
        set: setCommitCoAuthor,
        requestedByPerson: this.#requestedByPerson(senderAgentId, params.turnId, params.threadId),
        approve: (reason) => this.#ownerApproval(client, request, params, senderAgentId, reason),
      });
    }

    if (LINUX_COMPUTER_TOOLS.has(params.tool))
      return yield* handleLinuxComputerTool(params, this.#linuxComputer, {
        agentId: this.#requireAgent(senderAgentId).id,
        approve: (reason) => this.#ownerApproval(client, request, params, senderAgentId, reason),
        redact: (text) => this.#hooks.redactMcpForAgent(text),
      });

    if (PERSONAL_TOOLS.has(params.tool)) {
      const agent = this.#requireAgent(senderAgentId);
      const coderDefaults = coderDefaultsFrom(this.#hooks.modelDefaults());
      const providerState = (provider: CoderProvider, model?: string): CoderProviderState => {
        const chosen = coderDefaults[provider];
        const limit = this.#hooks.coderUsageLimit?.(chosen.agentProvider, model ?? chosen.model) ?? {
          limited: false,
          resetsAt: null,
        };
        return { status: this.#hooks.providerStatuses().find((row) => row.id === chosen.agentProvider), ...limit };
      };
      return yield* handlePersonalTool(params, this.#personalTools, {
        agent,
        grantedFolders: effectiveAgentFolders(agent),
        fullAccess: !agentWorkspaceConfined(agent),
        ownerFullAccess: this.#approvalAutomation.fullAccess(),
        executionThreadId,
        providerState,
        coderDefaults: () => coderDefaults,
        coderModels: (provider: CoderProvider) =>
          this.#hooks
            .listModels()
            .filter((model) => model.provider === CODER_DEFAULTS[provider].agentProvider)
            .map((model) => model.id),
        refreshProvider: (provider: CoderProvider) =>
          this.#hooks.refreshProviderStatus?.(CODER_DEFAULTS[provider].agentProvider) ?? Effect.void,
        ...(this.#hooks.readCoderQuota
          ? {
              readQuota: (provider: CoderProvider, model: string) =>
                this.#hooks.readCoderQuota?.(CODER_DEFAULTS[provider].agentProvider, model) ?? Effect.succeed(null),
            }
          : {}),
        approve: (reason, reconciliation) =>
          this.#ownerApproval(client, request, params, senderAgentId, reason, reconciliation ? { reconciliation } : {}),
        continuationFolderAllowed: (folder) => {
          const current = this.#store.get(senderAgentId);
          if (!current) return false;
          const access = coderFolderAccess(
            resolveCoderFolder(folder, { workspace: current.workspacePath, granted: effectiveAgentFolders(current) }),
            !agentWorkspaceConfined(current) || this.#approvalAutomation.fullAccess(),
          );
          return "folder" in access && access.folder === folder && !access.needsGrant;
        },
        folderRefusal: (folder) => this.#hooks.agentFolderRefusal?.(senderAgentId, folder) ?? Effect.succeed(null),
        grantFolder: (folder) =>
          this.#hooks.grantAgentFolder?.(senderAgentId, folder) ??
          Effect.fail(new ToolOperationFailed({ cause: new Error(sourceText("error.agent.toolRequestInvalid")) })),
        existingWorkRun: (runId) =>
          this.#conversation
            .ensureSnapshot(senderAgentId, executionThreadId)
            .messages.find(({ id }) => id === workRunMessageId(runId))?.workRun,
        showWorkRun: (run) => this.#showWorkRun(senderAgentId, executionThreadId, params.turnId, run),
        builderRunsChanged: () => this.#hooks.builderRunsChanged?.(),
        coderMcpServers: () => this.#hooks.coderMcpServers?.(senderAgentId) ?? Effect.succeed({}),
        settleCoderRun: (recovery) => this.#hooks.settleCoderRun?.(senderAgentId, recovery) ?? Effect.void,
        showSetting: () =>
          this.#postSystemCard(senderAgentId, executionThreadId, params.turnId, {
            itemType: settingLinkItemType("connections.composio"),
            text: sourceText("status.agent.settingShown", { setting: "Composio" }),
            eventType: "setting.shown",
            detail: { settingId: "connections.composio" },
          }),
        redact: (text) => this.#hooks.redactMcp(text),
      });
    }

    if (params.tool === "delete_agent")
      return yield* handleDeleteAgentTool(params, senderAgentId, {
        listAgents: () => this.#hooks.listAgents(),
        ensureDeletable: (agentId) => this.#hooks.ensureAgentDeletable(agentId),
        deleteAgent: (agentId) => this.#hooks.deleteAgent(agentId),
        requestedByPerson: this.#requestedByPerson(senderAgentId, params.turnId, params.threadId),
        approve: (reason) => this.#ownerApproval(client, request, params, senderAgentId, reason),
        redactMcp: (text) => this.#hooks.redactMcp(text),
      });

    if (params.tool === "react_to_user_message") return yield* this.#react(params, senderAgentId);

    if (params.tool === "pin_message") return yield* this.#pin(params, senderAgentId);

    return yield* this.#sendMessage(params, senderAgentId);
  });

  readonly #renderVisual = Effect.fn("MarionToolRouter.renderVisual")(function* (
    this: MarionToolRouter,
    params: DynamicToolCallParams,
    senderAgentId: string,
    executionThreadId: string,
  ) {
    const parsed = htmlRenderToolSchema.safeParse(params.arguments, { reportInput: true });
    if (!parsed.success) return marionToolFailure(profileToolErrorMessage(parsed.error));
    const args = parsed.data;
    const messageId = visualReplyMessageId(params.threadId, params.turnId, params.callId);
    if (
      this.#conversation.ensureSnapshot(senderAgentId, executionThreadId).messages.some(({ id }) => id === messageId)
    ) {
      return marionToolResult({ status: "shown", messageId });
    }
    yield* this.#addGeneratedMessage({
      agentId: senderAgentId,
      threadId: executionThreadId,
      turnId: params.turnId,
      messageId,
      file: {
        bytes: new TextEncoder().encode(args.html),
        name: `${visualReplyFileName(args.title)}.html`,
        mimeType: "text/html",
      },
      text: args.title,
      itemType: chatVisualItemType(args.height),
      eventType: "response.visual-added",
      detail: (attachmentId) => ({ turnId: params.turnId, messageId, attachmentId }),
    });
    return marionToolResult({ status: "shown", messageId });
  });

  readonly #setBackdrop = Effect.fn("MarionToolRouter.setBackdrop")(function* (
    this: MarionToolRouter,
    params: DynamicToolCallParams,
    senderAgentId: string,
    executionThreadId: string,
  ) {
    if (this.#channels.store.channelForThread(executionThreadId)) {
      return marionToolFailure("Only a turn in your own Marion Agent chat can set the backdrop.");
    }
    if (this.#conversation.isTaskThread(executionThreadId)) {
      return marionToolFailure("Set the backdrop from your own chat, not from a task thread.");
    }
    const parsed = setBackdropToolSchema.safeParse(params.arguments, { reportInput: true });
    if (!parsed.success) return marionToolFailure(profileToolErrorMessage(parsed.error));
    const args = parsed.data;
    const messageId = backdropMessageId(params.threadId, params.turnId, params.callId);
    if (
      this.#conversation.ensureSnapshot(senderAgentId, executionThreadId).messages.some(({ id }) => id === messageId)
    ) {
      return marionToolResult({ status: "set", messageId });
    }
    yield* this.#addGeneratedMessage({
      agentId: senderAgentId,
      threadId: executionThreadId,
      turnId: params.turnId,
      messageId,
      file: {
        bytes: new TextEncoder().encode(
          withChatBackdropRequesters(
            withChatBackdropBubbles(args.html, {
              ...(args.bubbles?.yours === undefined ? {} : { yours: lowerCaseColor(args.bubbles.yours) }),
              ...(args.bubbles?.agents === undefined ? {} : { agents: lowerCaseColor(args.bubbles.agents) }),
            }),
            this.#turnRequesters(senderAgentId, params.turnId),
          ),
        ),
        name: `${visualReplyFileName(args.title)}.html`,
        mimeType: "text/html",
      },
      text: args.title,
      itemType: CHAT_BACKDROP_ITEM_TYPE,
      eventType: "response.backdrop-set",
      detail: (attachmentId) => ({ turnId: params.turnId, messageId, attachmentId }),
    });
    return marionToolResult({ status: "set", messageId });
  });

  readonly #addGeneratedMessage = Effect.fn("MarionToolRouter.addGeneratedMessage")(function* (
    this: MarionToolRouter,
    message: {
      agentId: string;
      threadId: string;
      turnId: string;
      messageId: string;
      file: { bytes: Uint8Array; name: string; mimeType: string };
      text: string;
      itemType: string;
      eventType: string;
      detail: (attachmentId: string) => Record<string, string | number>;
      imageGeneration?: ImageGenerationInfo | undefined;
      videoGeneration?: VideoGenerationInfo | undefined;
    },
  ) {
    const attachment = yield* this.#mailbox
      .stageGeneratedBytes({ ...message.file, ownerAgentId: message.agentId, ownerThreadId: message.threadId })
      .pipe(toToolOperationFailed);
    const savedPath = this.#mailbox.attachmentPath(attachment.id);
    const snapshot = this.#conversation.ensureSnapshot(message.agentId, message.threadId);
    snapshot.messages.push({
      id: message.messageId,
      turnId: message.turnId,
      author: "assistant",
      source: "assistant",
      text: message.text,
      createdAt: new Date().toISOString(),
      status: "completed",
      itemType: message.itemType,
      attachments: [attachment],
      ...(message.imageGeneration ? { imageGeneration: message.imageGeneration } : {}),
      ...(message.videoGeneration ? { videoGeneration: message.videoGeneration } : {}),
    });
    sortConversationMessages(snapshot.messages);
    try {
      const persisted = this.#mailbox.persistGeneratedAttachmentsWithConversation(
        snapshot,
        message.eventType,
        message.detail(attachment.id),
        [attachment.id],
      );
      snapshot.revision = persisted.revision;
    } catch (error) {
      const messageIndex = snapshot.messages.findIndex((candidate) => candidate.id === message.messageId);
      if (messageIndex >= 0) snapshot.messages.splice(messageIndex, 1);
      yield* this.#mailbox.discardStagedGeneratedAttachments([attachment.id]).pipe(toToolOperationFailed);
      throw error;
    }
    this.#conversation.publishConversation(snapshot);
    return savedPath;
  });

  readonly #previewVisual = Effect.fn("MarionToolRouter.previewVisual")(function* (
    this: MarionToolRouter,
    params: DynamicToolCallParams,
  ) {
    const parsed = htmlPreviewToolSchema.safeParse(params.arguments, { reportInput: true });
    if (!parsed.success) return marionToolFailure(profileToolErrorMessage(parsed.error));
    const args = parsed.data;
    const preview = this.#visualPreview;
    if (!preview) return marionToolFailure("This Marion Agent cannot draw a page. Call html_render without a preview.");
    return yield* preview
      .capture({
        html: args.html,
        width: args.width ?? CHAT_VISUAL_PREVIEW_DEFAULT_WIDTH,
        appearance: args.appearance ?? "dark",
      })
      .pipe(
        Effect.map(
          ({ imageUrl, contentHeight, console }): DynamicToolResult => ({
            success: true,
            contentItems: [
              { type: "inputText", text: JSON.stringify({ contentHeight, console }) },
              { type: "inputImage", imageUrl },
            ],
          }),
        ),
        Effect.catchTag("ChatVisualPreviewFailed", (failure) => Effect.succeed(marionToolFailure(failure.reason))),
      );
  });

  readonly #readImage = Effect.fn("MarionToolRouter.readImage")(function* (
    this: MarionToolRouter,
    senderAgentId: string,
    params: DynamicToolCallParams,
  ) {
    const parsed = readImageToolSchema.safeParse(params.arguments, { reportInput: true });
    if (!parsed.success) return marionToolFailure(profileToolErrorMessage(parsed.error));
    const fitImage = this.#fitImage;
    if (!fitImage) return marionToolFailure("This Marion Agent cannot open images.");
    const bytes = yield* Effect.acquireUseRelease(
      this.#attachments.openSources(senderAgentId, [parsed.data.path], { allowAnyReadablePath: true }),
      ([source]) =>
        attachmentCall(async () => {
          if (!source) throw new Error("The image file was not found.");
          const { size } = await source.handle.stat();
          if (size === 0) throw new Error("The image file is empty. Ask the user to attach the image again.");
          if (size > READ_IMAGE_MAX_FILE_BYTES)
            throw new Error(`The image file is larger than ${READ_IMAGE_MAX_FILE_BYTES / 1024 / 1024} MB.`);
          const bytes = Buffer.alloc(size);
          const { bytesRead } = await source.handle.read(bytes, 0, size, 0);
          return bytes.subarray(0, bytesRead);
        }),
      (sources) => Effect.promise(() => Promise.allSettled(sources.map((source) => source.handle.close()))),
    );
    const fitted = yield* Effect.result(fitImage(bytes, "tool"));
    if (Result.isFailure(fitted)) {
      const { reason, detail } = fitted.failure;
      logger.warn("marion.read_image could not open an image.", { reason, detail });
      if (reason === "unsupported")
        return marionToolFailure(
          `Marion Agent can open PNG, JPEG, GIF, WebP, HEIC, HEIF and AVIF images. This file is not one of them: ${detail}`,
        );
      if (reason === "tooLarge")
        return marionToolFailure(
          `The image is too large. Make a smaller copy first, such as 4000 pixels wide. ${detail}`,
        );
      return marionToolFailure(`Marion Agent could not convert the image. Make a PNG or JPEG copy first. ${detail}`);
    }
    const { dataUrl, width, height, sourceWidth, sourceHeight } = fitted.success;
    const size = { width, height, sourceWidth, sourceHeight };
    return {
      success: true,
      contentItems: [
        { type: "inputText", text: JSON.stringify(size) },
        { type: "inputImage", imageUrl: dataUrl },
      ],
    } satisfies DynamicToolResult;
  });

  readonly #readVideo = Effect.fn("MarionToolRouter.readVideo")(function* (
    this: MarionToolRouter,
    params: DynamicToolCallParams,
  ) {
    const parsed = readVideoToolSchema.safeParse(params.arguments, { reportInput: true });
    if (!parsed.success) return marionToolFailure(profileToolErrorMessage(parsed.error));
    const reader = this.#videoReader;
    if (!reader) return marionToolFailure("This Marion Agent cannot read videos. Use marion_browser to read the page.");
    return yield* reader.read({ url: parsed.data.url, frames: parsed.data.frames ?? READ_VIDEO_DEFAULT_FRAMES }).pipe(
      Effect.map(({ frames, transcriptNote, framesNote, ...details }): DynamicToolResult => {
        const redact = (note: string | null) => (note === null ? null : this.#hooks.redactMcp(note));
        const text = JSON.stringify({
          ...details,
          transcriptNote: redact(transcriptNote),
          framesNote: redact(framesNote),
          frameSeconds: frames.map(({ seconds }) => seconds),
        });
        return {
          success: true,
          contentItems: [
            { type: "inputText", text },
            ...frames.map(({ imageUrl }) => ({ type: "inputImage" as const, imageUrl })),
          ],
        };
      }),
      Effect.catchTag("VideoReadFailed", (failure) =>
        Effect.succeed(marionToolFailure(this.#hooks.redactMcp(failure.reason))),
      ),
    );
  });

  readonly #screenCaptureTool = Effect.fn("MarionToolRouter.screenCaptureTool")(function* (
    this: MarionToolRouter,
    client: AgentClient,
    request: AppServerRequest,
    params: DynamicToolCallParams,
  ) {
    const agentId = this.#conversation.agentForThread(params.threadId);
    const agent = agentId ? this.#hooks.listAgents().find((candidate) => candidate.id === agentId) : undefined;
    if (!agent) return marionToolFailure(sourceText("error.agent.toolRequestInvalid"));
    if (!agentComputerUseEnabled(agent)) return marionToolFailure(sourceText("error.agent.screenCaptureOff"));
    const host = this.#screenCapture;
    if (!host) return marionToolFailure(sourceText("error.agent.screenCaptureUnavailable"));
    const threadId = this.#conversation.publicThreadId(agent.id, params.threadId);
    const channelId = this.#channels.store.channelForThread(threadId);
    if (params.tool === "list_capture_sources") {
      const sources = yield* Effect.result(host.listSources());
      return Result.isFailure(sources) ? captureFailure(sources.failure) : marionToolResult(sources.success);
    }
    const parsed = captureScreenToolSchema.safeParse(params.arguments, { reportInput: true });
    if (!parsed.success) return marionToolFailure(profileToolErrorMessage(parsed.error));
    const capture = parsed.data;
    const messageId = responseAttachmentMessageId(params.threadId, params.turnId, params.callId);
    if (this.#conversation.ensureSnapshot(agent.id, threadId).messages.some(({ id }) => id === messageId)) {
      return marionToolResult({ status: "shown", messageId });
    }
    const target = yield* this.#captureApprovalReason(host, capture);
    if (typeof target !== "string") return target;
    const promptsForPermission = yield* host.promptsForPermission();
    const channelName = channelId ? this.#channels.store.get(channelId).name : null;
    const reason = [
      target,
      promptsForPermission ? sourceText("status.agent.screenCapturePermissionNext") : null,
      channelName === null ? null : sourceText("status.agent.screenCaptureChannel", { channel: channelName }),
    ]
      .filter((part) => part !== null)
      .join(" ");
    const decision = yield* this.#attention.awaitToolApproval(
      client,
      request,
      {
        requestId: request.id,
        agentId: agent.id,
        threadId,
        turnId: params.turnId,
        kind: "permissions",
        command: null,
        cwd: null,
        reason,
        grantRoot: null,
        permissions: null,
      },
      { alwaysAsk: channelId !== null || promptsForPermission },
    );
    if (decision !== "accept") return marionToolFailure(sourceText("error.agent.screenCaptureDeclined"));
    const image = yield* Effect.result(host.capture(capture));
    if (Result.isFailure(image)) return captureFailure(image.failure);
    return yield* this.#showCapture(agent.id, threadId, params, messageId, image.success);
  });

  readonly #mcpServerTool = Effect.fn("MarionToolRouter.mcpServerTool")(function* (
    this: MarionToolRouter,
    client: AgentClient,
    request: AppServerRequest,
    params: DynamicToolCallParams,
  ) {
    const agentId = this.#conversation.agentForThread(params.threadId);
    const servers = this.#mcpServers;
    if (!agentId || !servers || !isMcpServerTool(params.tool))
      return marionToolFailure(sourceText("error.agent.toolRequestInvalid"));
    const threadId = this.#conversation.publicThreadId(agentId, params.threadId);
    const agent = this.#store.list().find((candidate) => candidate.id === agentId);
    const computerUse = agent ? agentComputerUseEnabled(agent) : false;
    const agentServers = { ...servers, builtIn: () => agentMcpServers(servers.builtIn(), computerUse) };
    return yield* handleMcpServerTool(agentServers, {
      tool: params.tool,
      agentId,
      arguments: params.arguments,
      approve: (reason, cwd) =>
        this.#attention
          .awaitToolApproval(client, request, {
            requestId: request.id,
            agentId,
            threadId,
            turnId: params.turnId,
            kind: "permissions",
            command: null,
            cwd: cwd ?? null,
            reason,
            grantRoot: null,
            permissions: null,
          })
          .pipe(
            Effect.map((decision) => decision === "accept"),
            toToolOperationFailed,
          ),
      keysFromPerson: (values) => this.#keysFromPerson(agentId, params.turnId, threadId, values),
      requestSignIn: (config) => toolStep(() => this.#postMcpSignInCard(agentId, threadId, params.turnId, config)),
      added: (config) => this.#recordMcpServerAdder(agentId, params.turnId, config),
      removed: (mcpServerId) => this.#keepMcpServerOwners(this.#mcpServerOwners?.removed(mcpServerId)),
    });
  });

  readonly #keysFromPerson = Effect.fn("MarionToolRouter.keysFromPerson")(function* (
    this: MarionToolRouter,
    agentId: string,
    turnId: string,
    threadId: string,
    values: readonly string[],
  ) {
    const channelId = this.#channels.store.channelForThread(threadId);
    if (!channelId) return this.#requestedByPerson(agentId, turnId, threadId);
    for (const value of values) {
      const token = value.trim().split(/\s+/u).at(-1) ?? value;
      const holds = yield* this.#channels
        .localRequestHolds(channelId, agentId, turnId, token)
        .pipe(Effect.catch(() => Effect.succeed(false)));
      if (!holds) return false;
    }
    return true;
  });

  readonly #searchSignIns = Effect.fn("MarionToolRouter.searchSignIns")(function* (
    this: MarionToolRouter,
    agentId: string,
    params: DynamicToolCallParams,
  ) {
    const servers = this.#mcpServers;
    if (!servers || params.tool !== "tool_search") return [];
    const configs = servers.list();
    const names = new Set(
      namesInSearch(
        params,
        configs.map(({ name }) => name),
      ),
    );
    if (names.size === 0) return [];
    const threadId = this.#conversation.publicThreadId(agentId, params.threadId);
    return yield* searchSignIns(
      servers,
      configs.filter(({ name }) => names.has(name)),
      (config) => toolStep(() => this.#postMcpSignInCard(agentId, threadId, params.turnId, config)),
    ).pipe(
      Effect.catch((failure) => {
        logger.warn("A tool search could not test an MCP server.", {
          error: servers.redact(profileToolErrorMessage(failure.cause)),
        });
        return Effect.succeed([]);
      }),
    );
  });

  #recordMcpServerAdder(agentId: string, turnId: string, config: McpServerConfig) {
    const [personId, ...others] = this.#turnRequesters(agentId, turnId);
    if (personId === undefined || others.length > 0 || !(this.#channels.hooks.remotePerson?.(personId) ?? false))
      return Effect.void;
    return this.#keepMcpServerOwners(this.#mcpServerOwners?.added(config.id, personId));
  }

  #keepMcpServerOwners(change: Effect.Effect<void, { readonly cause: unknown }> | undefined): Effect.Effect<void> {
    if (!change) return Effect.void;
    return change.pipe(
      Effect.catch((failure) =>
        Effect.sync(() =>
          logger.warn("Marion Agent could not update who added an MCP server.", {
            error: failure.cause instanceof Error ? failure.cause.name : "unknown",
          }),
        ),
      ),
    );
  }

  #postMcpSignInCard(agentId: string, threadId: string, turnId: string, config: McpServerConfig): void {
    const itemType = mcpSignInItemType({ mcpServerId: config.id });
    const messages = this.#conversation.ensureSnapshot(agentId, threadId).messages;
    if (messages.some((message) => message.turnId === turnId && message.itemType === itemType)) return;
    this.#postSystemCard(agentId, threadId, turnId, {
      itemType,
      text: sourceText("status.agent.mcpSignInRequested", { name: config.name }),
      eventType: "mcp.sign_in_requested",
      detail: { mcpServerId: config.id },
    });
  }

  #runRoutinePause(
    params: DynamicToolCallParams,
    senderAgentId: string,
  ): { agentId: string; routineId: string; scheduledFor: string } | null {
    if (params.tool !== "update_routine" || !isRecord(params.arguments) || params.arguments.active !== false)
      return null;
    const { agentId, routineId } = params.arguments;
    if ((agentId !== undefined && agentId !== senderAgentId) || !isString(routineId)) return null;
    const ownRun = this.#mailbox
      .findDeliveriesByTurn(senderAgentId, params.turnId)
      .map(({ delivery }) => delivery.sender)
      .find((sender) => sender.kind === "routine" && sender.routineId === routineId);
    const active =
      ownRun?.kind === "routine" &&
      this.#routines.listFor(senderAgentId).some((routine) => routine.id === routineId && routine.active);
    return active ? { agentId: senderAgentId, routineId, scheduledFor: ownRun.scheduledFor } : null;
  }

  #endRoutineRunTurn(params: DynamicToolCallParams, ended: "failed" | "quiet"): ("resumed" | "kept" | "failed")[] {
    const runTurn = this.#routineRunTurns.get(params.turnId);
    this.#noteRoutineRunTurn(params.turnId, { ended: runTurn?.ended === "failed" ? "failed" : ended, paused: [] });
    return (runTurn?.paused ?? []).map((pause) => this.#routines.resumeAfterRunPause(pause, params));
  }

  #noteRoutineRunTurn(turnId: string, state: RoutineRunTurn): void {
    this.#routineRunTurns.delete(turnId);
    this.#routineRunTurns.set(turnId, state);
    if (this.#routineRunTurns.size <= ROUTINE_RUN_TURNS) return;
    const [oldest] = this.#routineRunTurns.keys();
    if (oldest !== undefined) this.#routineRunTurns.delete(oldest);
  }

  #servesTeammateRequest(agentId: string, turnId: string, executionThreadId: string): boolean {
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId).length;
    return (
      deliveries > 0 &&
      !this.#channels.store.channelForThread(executionThreadId) &&
      this.#mailbox.openTeammateRequestIds(agentId, turnId).length === deliveries
    );
  }

  #outsideChatRefuses(params: DynamicToolCallParams): boolean {
    const agentId = this.#conversation.agentForThread(params.threadId);
    if (!agentId || !this.#tasks.outsideChat(this.#conversation.publicThreadId(agentId, params.threadId))) return false;
    return params.namespace !== "marion" || !OUTSIDE_CHAT_TOOLS.has(params.tool);
  }

  #requestedByPerson(agentId: string, turnId: string, threadId: string): boolean {
    const executionThreadId = this.#conversation.publicThreadId(agentId, threadId);
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    return (
      deliveries.length > 0 &&
      deliveries.every(
        ({ delivery }) =>
          delivery.sender.kind === "mission" ||
          (delivery.sender.kind === "user" && !this.#remoteMember(delivery.messageId)),
      ) &&
      (!this.#conversation.isExecutionThread(executionThreadId) ||
        (this.#tasks.isPersonThread(agentId, executionThreadId) &&
          !this.#channels.store.channelForThread(executionThreadId)))
    );
  }

  #askedByOwner(agentId: string, turnId: string, threadId: string): boolean {
    return (
      this.#requestedByPerson(agentId, turnId, threadId) &&
      this.#mailbox.findDeliveriesByTurn(agentId, turnId).every(({ delivery }) => delivery.sender.kind === "user")
    );
  }

  #withBrowserPrimer(threadId: string, result: DynamicToolResult): DynamicToolResult {
    if (this.#browserSchemasGiven.has(threadId)) return result;
    this.#browserSchemasGiven.add(threadId);
    return {
      ...result,
      contentItems: [
        ...result.contentItems,
        { type: "inputText", text: JSON.stringify({ browserTools: browserToolsPrimer() }) },
      ],
    };
  }

  #channelBrowserRefusal(threadId: string, agentId: string): DynamicToolResult | null {
    const channelId = this.#channels.store.channelForThread(threadId);
    if (!channelId || !this.#channels.store.exists(channelId)) return null;
    const channel = this.#channels.store.get(channelId);
    if (channelAllowsBrowser(channel, agentId)) return null;
    const browserAgent = channelBrowserAgent(channel);
    const text =
      typeof browserAgent === "string"
        ? `In this channel, only ${this.#channels.hooks.agents().find((agent) => agent.id === browserAgent)?.name ?? browserAgent} (agentId ${browserAgent}) can use the browser. Give the browser step to that member with channel_assign, and use its result.`
        : "No member can use the browser in this channel. Do the work without it, or tell the person that the browser is off in this channel.";
    return { success: false, contentItems: [{ type: "inputText", text }] };
  }

  #remoteMember(messageId: string): boolean {
    const member = this.#mailbox.senderMember(messageId);
    return member !== undefined && (this.#channels.hooks.remotePerson?.(member.id) ?? false);
  }

  #turnRequesters(agentId: string, turnId: string): string[] {
    const ids = new Set<string>();
    for (const { delivery } of this.#mailbox.findDeliveriesByTurn(agentId, turnId)) {
      if (delivery.sender.kind !== "user" && delivery.sender.kind !== "mission") continue;
      ids.add(this.#mailbox.senderMember(delivery.messageId)?.id ?? SIGNED_OUT_CHANNEL_MEMBER_ID);
    }
    return [...ids];
  }

  #chromeRequesters(agentId: string, turnId: string): string[] {
    const deliveries = this.#mailbox.findDeliveriesByTurn(agentId, turnId);
    return deliveries.some(({ delivery }) => this.#fromChrome(delivery.id))
      ? this.#turnRequesters(agentId, turnId)
      : [];
  }

  #memberRequesters(agentId: string, turnId: string): string[] {
    const ids = new Set<string>();
    for (const { delivery } of this.#mailbox.findDeliveriesByTurn(agentId, turnId)) {
      if (delivery.sender.kind === "agent") {
        for (const id of this.#mailbox.requesterIds(delivery.messageId)) ids.add(id);
        continue;
      }
      const member = this.#mailbox.senderMember(delivery.messageId);
      if (member && this.#remoteMember(delivery.messageId)) ids.add(member.id);
    }
    return [...ids];
  }

  #privateChatRefusal(params: DynamicToolCallParams, senderAgentId: string): string | null {
    const agents = this.#hooks.listAgents();
    const refusal = privateChatRefusal(params.tool, params.arguments, senderAgentId, agents);
    if (refusal !== null) return refusal;
    const channelId = isRecord(params.arguments) ? params.arguments.channelId : undefined;
    if (!isString(channelId) || !this.#channels.store.exists(channelId)) return null;
    const locked = lockedAgentIds(senderAgentId, agents);
    if (locked.size === 0) return null;
    const channel = this.#channels.store.get(channelId);
    return channel.members.some((member) => locked.has(member.agentId)) || locked.has(channel.leadAgentId ?? "")
      ? sourceText("error.backend.channelNotFound")
      : null;
  }

  #reachableAgents(senderAgentId: string, requesterIds: readonly string[]): AgentSummary[] {
    return reachableForPrivateChat(senderAgentId, this.#hooks.listAgents()).filter(
      (agent) =>
        agent.id === senderAgentId ||
        requesterIds.every(
          (personId) =>
            agentAccessRank(this.#channels.hooks.personAgentLevel?.(personId, agent.id) ?? "manage") >=
            agentAccessRank("chat"),
        ),
    );
  }

  #fromRemoteMember(agentId: string, turnId: string): boolean {
    return this.#mailbox
      .findDeliveriesByTurn(agentId, turnId)
      .some(({ delivery }) => this.#remoteMember(delivery.messageId));
  }

  postVaultNote(agentId: string, threadId: string, turnId: string, text: string): void {
    this.#postSystemCard(agentId, threadId, turnId, {
      itemType: VAULT_CHANGE_ITEM_TYPE,
      text,
      eventType: "vault.changed",
      detail: {},
    });
  }

  restoreCoderCard(
    agentId: string,
    threadId: string,
    turnId: string,
    run: ConversationWorkRun,
    interrupted: boolean,
  ): boolean {
    if (interrupted) {
      const saved = this.#conversation
        .ensureSnapshot(agentId, threadId)
        .messages.find(({ id }) => id === workRunMessageId(run.id))?.workRun;
      if (saved?.status === "completed" || saved?.status === "stopped") return false;
    }
    this.#writeWorkRun(agentId, threadId, turnId, run);
    return true;
  }

  resumeCoderRun(agentId: string, recovery: CoderRecovery): ResumedCoderRun | null {
    if (!this.#store.get(agentId)) return null;
    return resumedCoderRun(recovery, {
      redact: (text) => this.#hooks.redactMcp(text),
      showWorkRun: (run) => this.#showWorkRun(agentId, recovery.threadId, recovery.turnId, run),
      settleCoderRun: (settled) => this.#hooks.settleCoderRun?.(agentId, settled) ?? Effect.void,
      builderRunsChanged: () => this.#hooks.builderRunsChanged?.(),
    });
  }

  #showWorkRun(agentId: string, threadId: string, turnId: string, run: ConversationWorkRun): void {
    try {
      this.#writeWorkRun(agentId, threadId, turnId, run);
    } catch (error) {
      logger.warn("A work card could not be saved.", { error: toLogValue(error) });
    }
  }

  #writeWorkRun(agentId: string, threadId: string, turnId: string, run: ConversationWorkRun): void {
    const snapshot = structuredClone(this.#conversation.ensureSnapshot(agentId, threadId));
    const id = workRunMessageId(run.id);
    const existing = snapshot.messages.find((message) => message.id === id);
    const message: ConversationMessage = {
      id,
      turnId: existing?.turnId ?? turnId,
      author: "system",
      source: "system",
      status: "completed",
      createdAt: existing?.createdAt ?? run.startedAt,
      itemType: CONVERSATION_WORK_RUN_ITEM_TYPE,
      text: run.title,
      workRun: run,
    };
    snapshot.messages = existing
      ? snapshot.messages.map((candidate) => (candidate.id === id ? message : candidate))
      : [...snapshot.messages, message];
    snapshot.revision = this.#store.database.persistConversationChanges({
      agentId,
      threadId,
      activeTurnId: snapshot.activeTurnId,
      changedMessages: [message],
      eventType: run.status === "running" ? "work-run.updated" : "work-run.ended",
      detail: { runId: run.id, kind: run.kind, status: run.status },
    });
    this.#conversation.setSnapshot(agentId, snapshot);
    this.#conversation.publishConversation(snapshot);
  }

  #postSystemCard(
    agentId: string,
    threadId: string,
    turnId: string,
    card: {
      itemType: string;
      text: string;
      eventType: string;
      detail: Readonly<Record<string, string>>;
    },
  ): void {
    const snapshot = structuredClone(this.#conversation.ensureSnapshot(agentId, threadId));
    const message: ConversationMessage = {
      id: randomUUID(),
      turnId,
      author: "system",
      source: "system",
      status: "completed",
      createdAt: new Date().toISOString(),
      itemType: card.itemType,
      text: card.text,
    };
    snapshot.messages.push(message);
    snapshot.revision = this.#store.database.persistConversationChanges({
      agentId,
      threadId,
      activeTurnId: snapshot.activeTurnId,
      changedMessages: [message],
      eventType: card.eventType,
      detail: card.detail,
    });
    this.#conversation.setSnapshot(agentId, snapshot);
    this.#conversation.publishConversation(snapshot);
  }

  readonly #captureApprovalReason = Effect.fn("MarionToolRouter.captureApprovalReason")(function* (
    host: ScreenCaptureHost,
    capture: ScreenCaptureRequest,
  ) {
    if (capture.target === "region") {
      const { x, y, width, height } = capture.region;
      return sourceText("status.agent.screenCaptureRegion", { x, y, width, height });
    }
    if (capture.target === "window") {
      const listed = yield* Effect.result(host.listSources());
      if (Result.isFailure(listed)) return captureFailure(listed.failure);
      const window = listed.success.windows.find(({ id }) => id === capture.windowId);
      if (!window) return marionToolFailure(sourceText("error.agent.screenCaptureWindowMissing"));
      return sourceText("status.agent.screenCaptureWindow", { name: window.name });
    }
    const displays = yield* host.listDisplays();
    const display = capture.displayId
      ? displays.find(({ id }) => id === capture.displayId)
      : displays.find(({ primary }) => primary);
    if (capture.displayId && !display) return marionToolFailure(sourceText("error.agent.screenCaptureDisplayMissing"));
    return display?.name
      ? sourceText("status.agent.screenCaptureDisplay", { name: display.name })
      : sourceText("status.agent.screenCaptureScreen");
  });

  readonly #showCapture = Effect.fn("MarionToolRouter.showCapture")(function* (
    this: MarionToolRouter,
    agentId: string,
    threadId: string,
    params: DynamicToolCallParams,
    messageId: string,
    image: ScreenCaptureImage,
  ) {
    yield* this.#addGeneratedMessage({
      agentId,
      threadId,
      turnId: params.turnId,
      messageId,
      file: {
        bytes: image.png,
        name: `Screen capture ${new Date().toISOString().replace(/[:.]/gu, "-")}.png`,
        mimeType: "image/png",
      },
      text: "",
      itemType: "agent_attachment",
      eventType: "response.attachments-added",
      detail: () => ({ turnId: params.turnId, messageId, attachmentCount: 1 }),
    });
    const result: DynamicToolResult = {
      success: true,
      contentItems: [
        {
          type: "inputText",
          text: JSON.stringify({
            status: "shown",
            messageId,
            source: image.sourceName,
            width: image.width,
            height: image.height,
          }),
        },
        { type: "inputImage", imageUrl: `data:image/png;base64,${Buffer.from(image.png).toString("base64")}` },
      ],
    };
    return result;
  }, Effect.uninterruptible);

  readonly #createAgent = Effect.fn("MarionToolRouter.createAgent")(
    function* (
      this: MarionToolRouter,
      params: DynamicToolCallParams,
      senderAgentId: string,
    ): Effect.fn.Return<MarionToolResponse, ToolOperationFailed> {
      const args = createAgentToolSchema.parse(params.arguments, { reportInput: true });
      const hue = args.avatarHue ?? null;
      const caller = this.#requireAgent(senderAgentId);
      const listed = this.#hooks.listModels();
      const named = requestedToolModel(args, listed);
      if (named) requireRunnableProvider(named, this.#hooks.providerStatuses());
      const inherited =
        named === null
          ? (listed.find((model) => model.provider === caller.provider && model.id === caller.model) ?? null)
          : null;
      if (
        named === null &&
        inherited === null &&
        (caller.provider === "acp" || !listed.some((model) => model.provider === caller.provider))
      ) {
        throw new AgentSettingsRefused(sourceText("error.agent.creatorModelNotListed", { model: caller.model }));
      }
      if (inherited && args.reasoningEffort !== undefined) requireReasoningEffort(inherited, args.reasoningEffort);
      const requested = named ?? inherited;
      const reasoningEffort = args.reasoningEffort ?? (inherited ? caller.reasoningEffort : undefined);
      const lateEffort = requested === null ? args.reasoningEffort : undefined;
      const sectionId = this.#sidebarLayout?.getSnapshot().agentAssignments[senderAgentId] ?? null;
      const limits: Pick<UpdateAgentInput, "access" | "computerUse"> = {
        ...(workspaceAccessEnforced(caller) ? { access: "workspace" } : {}),
        ...(agentComputerUseEnabled(caller) ? {} : { computerUse: false }),
      };
      const create = (assign?: (agentId: string) => Effect.Effect<SidebarLayoutSnapshot, StoredStateFailure>) =>
        this.#hooks.createAgent(
          {
            name: args.name,
            description: args.description,
            initialMessage: args.initialMessage,
            avatarSeed: args.avatarSeed ?? randomUUID(),
            avatarHue: hue,
            ...(args.roleMode ? { roleMode: args.roleMode } : {}),
            ...(requested
              ? {
                  provider: requested.provider,
                  model: requested.id,
                  ...(reasoningEffort ? { reasoningEffort } : {}),
                  ...(inherited && caller.providerAccountId ? { providerAccountId: caller.providerAccountId } : {}),
                }
              : {}),
          },
          (agent) =>
            Effect.gen({ self: this }, function* () {
              if (assign) yield* assign(agent.id).pipe(toToolOperationFailed);
              if (!this.#approvalAutomation.autoApproves(caller.id) && this.#approvalAutomation.autoApproves(agent.id))
                yield* this.#approvalAutomation
                  .set({ agentId: agent.id, autoApprove: false })
                  .pipe(toToolOperationFailed);
              if (lateEffort !== undefined) {
                const models = this.#hooks.listModels();
                const model = models.find(
                  (candidate) => candidate.provider === agent.provider && candidate.id === agent.model,
                );
                if (!model) {
                  throw new Error(
                    sourceText("error.agent.modelNotListed", {
                      model: agent.model,
                      models: modelList(models, agent.provider),
                    }),
                  );
                }
                requireReasoningEffort(model, lateEffort);
              }
              if (args.title === undefined && lateEffort === undefined && Object.keys(limits).length === 0)
                return agent;
              return yield* this.#store
                .updateAgent({
                  agentId: agent.id,
                  ...(args.title === undefined ? {} : { title: args.title }),
                  ...(lateEffort === undefined ? {} : { reasoningEffort: lateEffort }),
                  ...limits,
                })
                .pipe(toToolOperationFailed);
            }).pipe(Effect.catchDefect((cause) => Effect.fail(new ToolOperationFailed({ cause })))),
        );
      const sidebar = this.#sidebarLayout;
      const created =
        sidebar && sectionId !== null
          ? yield* sidebar.withProfileAssignment(sectionId, create).pipe(toToolOperationFailed)
          : yield* create().pipe(toToolOperationFailed);
      return { success: true, contentItems: [{ type: "inputText", text: JSON.stringify(created) }] };
    },
    Effect.catchDefect((cause) => Effect.fail(new ToolOperationFailed({ cause }))),
    Effect.uninterruptible,
  );

  readonly #updateProfile = Effect.fn("MarionToolRouter.updateProfile")(
    function* (
      this: MarionToolRouter,
      params: DynamicToolCallParams,
      senderAgentId: string,
    ): Effect.fn.Return<MarionToolResponse, ToolOperationFailed> {
      const args = updateProfileToolSchema.parse(params.arguments, { reportInput: true });
      const {
        agentId,
        avatarHue,
        avatarPath,
        provider,
        model,
        reasoningEffort,
        providerAccountId,
        backupModels,
        access,
        computerUse,
        useDefaultModel,
        useDefaultEffort,
        ...fields
      } = args;
      const defaultChoices = defaultChoiceInput({
        useDefaultModel,
        useDefaultEffort,
        provider,
        model,
        reasoningEffort,
      });
      if (avatarPath !== undefined && args.avatarSeed !== undefined) {
        throw new Error("Use avatarPath or avatarSeed, not both.");
      }
      const runtimeRequest = { provider, model, reasoningEffort };
      if (
        Object.values(fields).every((value) => value === undefined) &&
        Object.values(runtimeRequest).every((value) => value === undefined) &&
        Object.keys(defaultChoices).length === 0 &&
        providerAccountId === undefined &&
        backupModels === undefined &&
        access === undefined &&
        computerUse === undefined &&
        avatarHue === undefined &&
        avatarPath === undefined
      ) {
        throw new Error("At least one profile field is required.");
      }
      const sender = this.#hooks.listAgents().find((agent) => agent.id === senderAgentId);
      if (!sender) throw new Error("The calling agent no longer exists.");
      const target = this.#requireAgent(agentId);
      if (widensAgentSettings(target, access, computerUse)) {
        return marionToolFailure(sourceText("error.agent.onlyUserWidensSettings"));
      }
      const accountFor = (ownProvider: AgentProvider) =>
        providerAccountId !== undefined
          ? (providerAccountId ?? undefined)
          : ownProvider === target.provider
            ? target.providerAccountId
            : undefined;
      const requestedProvider = provider ?? target.provider;
      const runtime = requestedRuntime(
        target,
        runtimeRequest,
        this.#hooks.agentModels({ provider: requestedProvider, providerAccountId: accountFor(requestedProvider) }),
      );
      requireRunnableChange(target, runtime, this.#hooks.providerStatuses());
      const ownProvider = runtime.provider ?? target.provider;
      const after: AgentModelChoice = {
        provider: ownProvider,
        model: runtime.model ?? target.model,
        providerAccountId: accountFor(ownProvider),
      };
      const current: AgentModelChoice = {
        provider: target.provider,
        model: target.model,
        providerAccountId: target.providerAccountId,
      };
      const own = target.usageLimitReturn && sameAgentModelChoice(after, current) ? target.usageLimitReturn : after;
      const backups =
        backupModels === undefined
          ? undefined
          : requestedBackupModels(
              backupModels,
              (choice) => this.#hooks.agentModels(choice),
              this.#hooks.providerAccounts,
              own,
            );
      const image =
        avatarPath === undefined
          ? undefined
          : yield* loadAvatarFile(avatarPath, sender.workspacePath, this.#avatarDecoder).pipe(toToolOperationFailed);
      const input: UpdateAgentInput = {
        agentId,
        ...(fields.name === undefined ? {} : { name: fields.name }),
        ...(fields.title === undefined ? {} : { title: fields.title }),
        ...(fields.description === undefined ? {} : { description: fields.description }),
        ...(fields.avatarSeed === undefined ? {} : { avatarSeed: fields.avatarSeed }),
        ...(fields.notifications === undefined ? {} : { notifications: fields.notifications }),
        ...runtime,
        ...defaultChoices,
        ...(providerAccountId === undefined ? {} : { providerAccountId }),
        ...(backups === undefined ? {} : { backupModels: backups }),
        ...restrictionInput(access, computerUse),
        ...(avatarHue === undefined ? {} : { avatarHue }),
      };
      let updated = yield* this.#hooks.updateAgent(input, senderAgentId).pipe(toToolOperationFailed);
      if (image !== undefined) {
        updated = yield* this.#hooks.setAvatar(agentId, image).pipe(toToolOperationFailed);
      } else if (args.avatarSeed !== undefined) {
        updated = yield* this.#hooks.setAvatar(agentId, null).pipe(toToolOperationFailed);
      }
      return {
        success: true,
        contentItems: [
          {
            type: "inputText",
            text: JSON.stringify({
              id: updated.id,
              name: updated.name,
              title: updated.title,
              description: updated.description,
              avatarSeed: updated.avatarSeed,
              avatarHue: updated.avatarHue,
              avatarUrl: updated.avatarUrl,
              provider: updated.provider,
              model: updated.model,
              ...agentReasoningEffort(
                updated,
                this.#hooks.agentModels({ provider: updated.provider, providerAccountId: updated.providerAccountId }),
              ),
              ...(updated.pendingRuntime ? { pendingRuntime: updated.pendingRuntime } : {}),
              ...effectiveRuntimeView(this.#hooks.resolvedRuntime(updated)),
              ...agentAccountSetup(updated),
              access: workspaceAccessEnforced(updated) ? "workspace" : "full",
              computerUse: agentComputerUseEnabled(updated),
              notifications: updated.notifications,
            }),
          },
        ],
      };
    },
    Effect.catchDefect((cause) => Effect.fail(new ToolOperationFailed({ cause }))),
    Effect.uninterruptible,
  );

  readonly #react = Effect.fn("MarionToolRouter.react")(
    function* (
      this: MarionToolRouter,
      params: DynamicToolCallParams,
      senderAgentId: string,
    ): Effect.fn.Return<MarionToolResponse, ToolOperationFailed> {
      const args = params.arguments;
      if (!isRecord(args) || !isMessageReaction(args.emoji)) {
        throw new Error("emoji must be exactly one complete Unicode emoji.");
      }
      if (this.#conversation.isExecutionThread(this.#conversation.publicThreadId(senderAgentId, params.threadId)))
        return marionToolFailure(
          "Reactions show only in your own chat, not in this thread. Do not react here; answer in text if needed.",
        );
      const delivery = this.#mailbox
        .findDeliveriesByTurn(senderAgentId, params.turnId)
        .findLast((candidate) => candidate.delivery.sender.kind === "user");
      if (!delivery) throw new Error("Only the current user message can receive an agent reaction.");
      const emoji = args.emoji;
      yield* this.#mailbox
        .setReaction(senderAgentId, delivery.delivery.id, { kind: "agent", agentId: senderAgentId }, emoji)
        .pipe(toToolOperationFailed);
      const snapshot = this.#conversation.ensureSnapshot(senderAgentId, params.threadId);
      this.#mailboxSync.syncMailboxMessages(snapshot);
      this.#conversation.emitConversation(snapshot);
      return marionToolResult({ status: "reacted", messageId: delivery.delivery.id, emoji: args.emoji });
    },
    Effect.catchDefect((cause) => Effect.fail(new ToolOperationFailed({ cause }))),
    Effect.uninterruptible,
  );

  readonly #pin = Effect.fn("MarionToolRouter.pin")(
    function* (
      this: MarionToolRouter,
      params: DynamicToolCallParams,
      senderAgentId: string,
    ): Effect.fn.Return<MarionToolResponse, ToolOperationFailed> {
      const args = isRecord(params.arguments) ? params.arguments : {};
      const quote = typeof args.quote === "string" ? args.quote.trim() : "";
      const pinned = args.pinned !== false;
      const threadId = this.#conversation.publicThreadId(senderAgentId, params.threadId);
      const turnMessages = this.#mailbox
        .findDeliveriesByTurn(senderAgentId, params.turnId)
        .filter((candidate) => candidate.delivery.sender.kind === "user")
        .map((candidate) => candidate.delivery.id);
      const target = quote
        ? this.#messagePins.findByQuote(senderAgentId, threadId, quote, {
            exclude: new Set(turnMessages),
            pinned,
          })?.id
        : turnMessages.at(-1);
      if (!target)
        return marionToolFailure(
          quote
            ? `No ${pinned ? "finished" : "pinned"} message of this chat contains that quote. Copy a short exact part of the message text and call this again.`
            : "This turn has no user message. Pass quote with a short exact part of the message to pin.",
        );
      const result = yield* this.#messagePins
        .setByAgent({ agentId: senderAgentId, threadId, messageId: target, pinned })
        .pipe(toToolOperationFailed);
      if (result.refused) return marionToolFailure(PIN_REFUSALS[result.refused]);
      const taskId = this.#tasks.taskForThread(threadId);
      const pins = result.snapshot.pins.filter((pin) => pin.taskId === taskId);
      return marionToolResult({
        status: pinned ? "pinned" : "unpinned",
        messageId: target,
        pinsInThisChat: pins.map((pin) => ({
          text: pin.text.slice(0, 160),
          pinnedBy:
            pin.pinnedBy.kind === "agent" ? (pin.pinnedBy.agentId === senderAgentId ? "you" : "agent") : "person",
        })),
      });
    },
    Effect.catchDefect((cause) => Effect.fail(new ToolOperationFailed({ cause }))),
    Effect.uninterruptible,
  );

  readonly #sendMessage = Effect.fn("MarionToolRouter.sendMessage")(
    function* (
      this: MarionToolRouter,
      params: DynamicToolCallParams,
      senderAgentId: string,
    ): Effect.fn.Return<MarionToolResponse, ToolOperationFailed> {
      if (params.tool !== "send_message" || !isRecord(params.arguments)) {
        throw new Error(`Unsupported Marion Agent tool: ${params.tool}`);
      }
      const recipientValues = params.arguments.recipientAgentIds;
      if (!Array.isArray(recipientValues) || !recipientValues.every((item) => isString(item))) {
        throw new Error("recipientAgentIds must be an array of agent ids.");
      }
      if (recipientValues.length !== new Set(recipientValues).size) {
        throw new Error("Duplicate recipients are not allowed.");
      }
      if (recipientValues.includes(senderAgentId)) throw new Error("An agent cannot message itself.");
      const requesterIds = this.#memberRequesters(senderAgentId, params.turnId);
      const agents = this.#reachableAgents(senderAgentId, requesterIds);
      const known = new Map(agents.map((agent) => [agent.id, agent]));
      for (const recipient of recipientValues) {
        const agent = known.get(recipient);
        if (!agent)
          throw new Error(
            unknownAgentMessage(
              recipient,
              agents.filter((candidate) => candidate.id !== senderAgentId),
            ),
          );
      }
      const paths = params.arguments.paths ?? [];
      if (!Array.isArray(paths) || !paths.every((item) => isString(item))) {
        throw new Error("paths must be an array of local file paths.");
      }
      const replyToMessageId = params.arguments.replyToMessageId;
      if (
        replyToMessageId !== undefined &&
        replyToMessageId !== null &&
        (!isString(replyToMessageId) || replyToMessageId.length > INPUT_LIMITS.identifier)
      ) {
        throw new Error("replyToMessageId must be a message id.");
      }
      if (!isString(params.arguments.text)) throw new Error("text is required.");
      const expectsReply = params.arguments.expectsReply;
      if (expectsReply !== undefined && typeof expectsReply !== "boolean") {
        throw new Error("expectsReply must be a boolean.");
      }

      const turnDeliveries = this.#mailbox.findDeliveriesByTurn(senderAgentId, params.turnId);
      const hop = this.#messageLimits.nextHop(
        turnDeliveries.map(({ delivery }) => ({
          messageId: delivery.messageId,
          fromAgent: delivery.sender.kind === "agent",
        })),
      );
      const messagingReturn = turnDeliveries
        .map(({ delivery }) => this.#mailbox.messagingOrigin(delivery.id))
        .find((origin) => origin !== null);
      const senderTaskId = turnDeliveries
        .map(({ delivery }) => this.#mailbox.taskIdForDelivery(delivery.id))
        .find((taskId) => taskId !== null);
      const replyReference =
        replyToMessageId
          ?.trim()
          .replace(/^"(.*)"$/s, "$1")
          .trim() || null;
      const replyTo = replyReference && this.#mailbox.replyReferenceMessageId(replyReference);
      if (replyReference && !replyTo) {
        const requestIds = turnDeliveries
          .filter(
            ({ delivery }) =>
              delivery.sender.kind === "agent" &&
              recipientValues.includes(delivery.sender.agentId) &&
              delivery.expectsReply !== false,
          )
          .map(({ delivery }) => delivery.messageId);
        return marionToolFailure(
          [
            sourceText("error.backend.replyReferenceUnknown", { id: replyReference }),
            ...(requestIds.length > 0
              ? [sourceText("error.backend.replyReferenceRequests", { ids: requestIds.join(", ") })]
              : []),
          ].join(" "),
        );
      }
      const answeredRequestIds = replyTo
        ? [replyTo]
        : turnDeliveries
            .filter(
              ({ delivery }) => delivery.sender.kind === "agent" && delivery.sender.agentId === recipientValues[0],
            )
            .map(({ delivery }) => delivery.messageId);
      const answersRecipient =
        expectsReply === false &&
        recipientValues.length === 1 &&
        answeredRequestIds.length > 0 &&
        answeredRequestIds.every((requestId) => this.#mailbox.requestSenderAgentId(requestId) === recipientValues[0]);
      const sentHop = answersRecipient
        ? Math.max(...answeredRequestIds.map((requestId) => this.#messageLimits.resultHop(requestId)))
        : hop;
      const blocked = this.#messageLimits.check(senderAgentId, recipientValues, sentHop);
      if (blocked) return marionToolFailure(agentMessageBlockText(blocked, known));
      const threadRequestIds = replyTo
        ? answeredRequestIds
        : answeredRequestIds.filter(
            (requestId) =>
              this.#mailbox.expectsReply(requestId) || this.#mailbox.sideThreadWaitsFor(senderAgentId, requestId),
          );
      const answerTaskIds = new Set(
        threadRequestIds.map((requestId) => this.#mailbox.answerTaskId(senderAgentId, requestId, recipientValues)),
      );
      const [answerTaskId = null] = answerTaskIds.size === 1 ? answerTaskIds : [];
      const taskId = answerTaskId && this.#tasks.threadId(answerTaskId) !== null ? answerTaskId : undefined;
      const messaging = this.#mailbox.answerReturn(answeredRequestIds, recipientValues);
      const text = params.arguments.text;
      const receipt = yield* this.#mailbox
        .enqueue({
          sender: { kind: "agent", agentId: senderAgentId },
          ...(requesterIds.length > 0 ? { requesterIds } : {}),
          recipientAgentIds: recipientValues,
          text,
          sourcePaths: paths,
          replyToMessageId: replyTo,
          ...(expectsReply === undefined ? {} : { expectsReply }),
          ...(messaging ? { messaging } : {}),
          ...(messagingReturn ? { messagingReturn } : {}),
          ...(senderTaskId ? { senderTaskId } : {}),
          ...(taskId ? { taskId } : {}),
          idempotencyKey: toolCallIdempotencyKey(params),
        })
        .pipe(toToolOperationFailed);
      this.#messageLimits.record(senderAgentId, recipientValues, receipt.messageId, sentHop);
      const deliveries = yield* Effect.forEach(
        receipt.deliveries,
        (delivery) =>
          this.#hooks.steerAgentMessage(delivery.recipientAgentId, delivery.id).pipe(
            Effect.map((steer) => {
              this.#mailboxSync.emitQueue(delivery.recipientAgentId);
              this.#drain.scheduleDrain(delivery.recipientAgentId);
              return sentDelivery(delivery, steer);
            }),
          ),
        { concurrency: "unbounded" },
      );
      const snapshot = this.#conversation.ensureSnapshot(senderAgentId, params.threadId);
      this.#mailboxSync.syncMailboxMessages(snapshot);
      this.#conversation.emitConversation(snapshot);
      return {
        success: true,
        contentItems: [{ type: "inputText", text: JSON.stringify({ ...receipt, deliveries }) }],
      };
    },
    Effect.catchDefect((cause) => Effect.fail(new ToolOperationFailed({ cause }))),
    Effect.uninterruptible,
  );
}

type SentDelivery = QueuedMessageReceipt["deliveries"][number] & {
  outcome?: "steered" | "queued";
  queuedBecause?: Exclude<AgentMessageSteer, "steered" | null>;
  note?: string;
};

const QUIET_NOTE = "This turn ends without a message or a notification. End your turn now.";

const QUIET_MARKER_NOTE = `This turn ends without a message or a notification. End your turn now with only ${ROUTINE_NO_UPDATE_MARKER} as your answer: no other text.`;

const RECIPIENT_QUEUES_NOTE =
  "The recipient's While working setting is Queue, so the message waits for its next turn. The user can set it to Steer.";

function sentDelivery(delivery: QueuedMessageReceipt["deliveries"][number], steer: AgentMessageSteer): SentDelivery {
  if (steer === "steered") return { ...delivery, status: "running", position: null, outcome: "steered" };
  if (delivery.status !== "queued") return delivery;
  if (steer === "recipient-queues")
    return { ...delivery, outcome: "queued", queuedBecause: steer, note: RECIPIENT_QUEUES_NOTE };
  return { ...delivery, outcome: "queued", ...(steer ? { queuedBecause: steer } : {}) };
}

const TEAM_MESSAGE_EXCERPT = 200;

const listAgentsToolSchema = z.object({ messagesFrom: z.array(z.string()).max(20).optional() });

function agentMessageBlockText(block: AgentMessageBlock, agents: ReadonlyMap<string, AgentSummary>): string {
  if (block.reason === "self") return sourceText("error.backend.agentMessageSelf");
  if (block.reason === "hops") return sourceText("error.backend.agentMessageHops", { hops: block.hops });
  return sourceText("error.backend.agentMessagePairRate", {
    name: agents.get(block.recipientAgentId)?.name ?? block.recipientAgentId,
  });
}
