import { BROWSER_SECRET_RESPONSE_PATH } from "@openbot/contracts/ipc";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { AGENT_BACKGROUND_WORK_CAPABILITY } from "@openbot/contracts/team-protocol/agent-background-work-v1";
import { AGENT_PENDING_RUNTIME_CAPABILITY } from "@openbot/contracts/team-protocol/agent-pending-runtime-v1";
import { AGENT_TASK_UI_BLOCKS_CAPABILITY } from "@openbot/contracts/team-protocol/agent-task-ui-blocks-v1";
import {
  addAttachmentDimensions,
  TEAM_ATTACHMENT_DIMENSIONS_CAPABILITY,
  withAttachmentDimensions,
} from "@openbot/contracts/team-protocol/attachment-dimensions-v1";
import {
  AGENT_ERROR_LINK_CAPABILITY,
  BROWSER_SIGN_IN_CAPABILITY,
  BROWSER_VAULT_SKIP_CAPABILITY,
  CHANNEL_BROWSER_CAPABILITY,
  CHANNEL_ISOLATION_CAPABILITY,
  CHANNEL_PICTURE_CAPABILITY,
  CHANNEL_SEEN_SUBTASKS_CAPABILITY,
  CHANNEL_TASK_WAITS_CAPABILITY,
  isAgentProfileRoute,
  supportsTeamSemanticTags,
  TEAM_AGENT_CREATE_MODEL_CAPABILITY,
  TEAM_CHANNEL_ATTENTION_CAPABILITY,
  TEAM_CONTEXT_USAGE_CAPABILITY,
  TEAM_HISTORY_EXTENT_CAPABILITY,
  TEAM_MEMORY_CHANGES_CAPABILITY,
  TEAM_PROMPT_MULTI_SELECT_CAPABILITY,
  TEAM_SUBAGENTS_CAPABILITY,
  TEAM_UI_BLOCKS_CAPABILITY,
  TEAM_USAGE_GROUPS_CAPABILITY,
  TEAM_USAGE_READ_FAILED_CAPABILITY,
  TEAM_USAGE_TERTIARY_CAPABILITY,
  TEAM_VIDEO_GENERATION_CAPABILITY,
} from "@openbot/contracts/team-protocol/current";
import { toWireAgentKeysObjectForPath } from "@openbot/contracts/team-protocol/current-agent-keys";
import { MCP_MANY_SERVERS_CAPABILITY } from "@openbot/contracts/team-protocol/mcp-many-servers-v1";
import {
  addNearPayments,
  TEAM_NEAR_PAYMENT_CAPABILITY,
  withNearPayments,
} from "@openbot/contracts/team-protocol/near-payment-v1";
import { optionalTeamEvent } from "@openbot/contracts/team-protocol/optional-events";
import {
  addPromptQuestionDetails,
  TEAM_PROMPT_DETAIL_CAPABILITY,
  withPromptQuestionDetails,
} from "@openbot/contracts/team-protocol/prompt-detail-v1";
import { PROVIDER_MANY_ACCOUNTS_CAPABILITY } from "@openbot/contracts/team-protocol/provider-many-accounts-v1";
import { QUEUE_HOLD_CAPABILITY, QUEUE_HOLD_SIGN_IN_CAPABILITY } from "@openbot/contracts/team-protocol/queue-hold-v1";
import { ROUTINE_RESULTS_WHATSAPP_CAPABILITY } from "@openbot/contracts/team-protocol/routine-results-whatsapp-v1";
import { teamSideRouteCodec } from "@openbot/contracts/team-protocol/side-routes";
import {
  addSkillSuggestionNames,
  SKILL_LEARNING_CAPABILITY,
  withSkillSuggestionNames,
} from "@openbot/contracts/team-protocol/skill-learning-v1";
import { STORAGE_WORKFLOW_FILES_CAPABILITY } from "@openbot/contracts/team-protocol/storage-workflow-files-v1";
import { decodeSyncServerMessage } from "@openbot/contracts/team-protocol/sync-v1";
import {
  addUiBlockAutoAnswers,
  TEAM_UI_BLOCK_AUTO_ANSWER_CAPABILITY,
  withUiBlockAutoAnswers,
} from "@openbot/contracts/team-protocol/ui-block-auto-answer-v1";
import {
  addUiBlockLocationRequests,
  TEAM_UI_BLOCK_LOCATION_CAPABILITY,
  withUiBlockLocationRequests,
} from "@openbot/contracts/team-protocol/ui-block-location-v1";
import {
  addUiBlockVaultRequests,
  TEAM_UI_BLOCK_VAULT_CAPABILITY,
  withUiBlockVaultRequests,
} from "@openbot/contracts/team-protocol/ui-block-vault-v1";
import {
  decodeTeamProtocolV2EventFrame,
  encodeTeamProtocolV2Frame,
  type TeamProtocolV2Json,
} from "@openbot/contracts/team-protocol/v2";
import { createTeamProtocolV2Event } from "@openbot/contracts/team-protocol/v2-adapter";
import {
  createTeamProtocolV4Event,
  decodeTeamProtocolV4WebRtcHttpRequest,
  encodeTeamProtocolV4WebRtcHttpResponse,
} from "@openbot/contracts/team-protocol/v4-webrtc-adapter";
import { TEAM_LOCAL_PROVIDERS_CAPABILITY } from "@openbot/contracts/team-protocol/v5";
import {
  createTeamProtocolV5Event,
  decodeTeamProtocolV5WebRtcHttpRequest,
  encodeTeamProtocolV5WebRtcHttpResponse,
} from "@openbot/contracts/team-protocol/v5-webrtc-adapter";
import { TEAM_CURSOR_CLINE_CAPABILITY } from "@openbot/contracts/team-protocol/v6";
import {
  createTeamProtocolV6Event,
  decodeTeamProtocolV6WebRtcHttpRequest,
  encodeTeamProtocolV6WebRtcHttpResponse,
} from "@openbot/contracts/team-protocol/v6-webrtc-adapter";
import { TEAM_PI_MUSE_CAPABILITY } from "@openbot/contracts/team-protocol/v7";
import {
  createTeamProtocolV7Event,
  decodeTeamProtocolV7WebRtcHttpRequest,
  encodeTeamProtocolV7WebRtcHttpResponse,
} from "@openbot/contracts/team-protocol/v7-webrtc-adapter";
import { TEAM_OPEN_PROVIDERS_CAPABILITY } from "@openbot/contracts/team-protocol/v8";
import {
  createTeamProtocolV8Event,
  decodeTeamProtocolV8WebRtcHttpRequest,
  encodeTeamProtocolV8WebRtcHttpResponse,
} from "@openbot/contracts/team-protocol/v8-webrtc-adapter";
import {
  decodeTeamProtocolSupportV9,
  TEAM_LONG_CAPABILITY_LISTS_CAPABILITY,
} from "@openbot/contracts/team-protocol/v9";
import { decodeTeamProtocolV9WebRtcHttpRequest } from "@openbot/contracts/team-protocol/v9-webrtc-adapter";
import {
  decodeTeamProtocolSupportV10,
  TEAM_CAPABILITY_BASELINE_CAPABILITY,
  TEAM_PROTOCOL_V10,
} from "@openbot/contracts/team-protocol/v10";

export function forwardedPeerProtocol(capabilities: ReadonlySet<string>): number | null {
  if (capabilities.has(TEAM_CAPABILITY_BASELINE_CAPABILITY)) return TEAM_PROTOCOL_V10;
  if (capabilities.has(TEAM_LONG_CAPABILITY_LISTS_CAPABILITY)) return 9;
  if (capabilities.has(TEAM_OPEN_PROVIDERS_CAPABILITY)) return 8;
  if (capabilities.has(TEAM_PI_MUSE_CAPABILITY)) return 7;
  if (capabilities.has(TEAM_CURSOR_CLINE_CAPABILITY)) return 6;
  if (capabilities.has(TEAM_LOCAL_PROVIDERS_CAPABILITY)) return 5;
  return capabilities.has("opencode") ? 4 : null;
}

function requestDecoder(protocol: number) {
  if (protocol >= 9) return decodeTeamProtocolV9WebRtcHttpRequest;
  if (protocol === 8) return decodeTeamProtocolV8WebRtcHttpRequest;
  if (protocol === 7) return decodeTeamProtocolV7WebRtcHttpRequest;
  if (protocol === 6) return decodeTeamProtocolV6WebRtcHttpRequest;
  if (protocol === 5) return decodeTeamProtocolV5WebRtcHttpRequest;
  return decodeTeamProtocolV4WebRtcHttpRequest;
}

function responseEncoder(protocol: number) {
  if (protocol >= 8) return encodeTeamProtocolV8WebRtcHttpResponse;
  if (protocol === 7) return encodeTeamProtocolV7WebRtcHttpResponse;
  if (protocol === 6) return encodeTeamProtocolV6WebRtcHttpResponse;
  if (protocol === 5) return encodeTeamProtocolV5WebRtcHttpResponse;
  return encodeTeamProtocolV4WebRtcHttpResponse;
}

function isCompatibilityRead(method: string, path: string, status: number): boolean {
  return method === "GET" && path === TEAM_API_ROUTES.compatibility && status === 200;
}

export function forwardedRequestBody(
  method: string,
  path: string,
  body: TeamProtocolV2Json,
  peerCapabilities: ReadonlySet<string>,
  protocol: number,
): string {
  const sideRoute = teamSideRouteCodec(path);
  if (sideRoute)
    return JSON.stringify(
      sideRoute.request(path, body, {
        channelIsolation: peerCapabilities.has(CHANNEL_ISOLATION_CAPABILITY),
        channelPicture: peerCapabilities.has(CHANNEL_PICTURE_CAPABILITY),
        channelBrowser: peerCapabilities.has(CHANNEL_BROWSER_CAPABILITY),
        providerManyAccounts: peerCapabilities.has(PROVIDER_MANY_ACCOUNTS_CAPABILITY),
      }),
    );
  const decoded = requestDecoder(protocol)(method, path, body, {
    preserveSemanticTags: supportsTeamSemanticTags(peerCapabilities),
    agentCreateModel: peerCapabilities.has(TEAM_AGENT_CREATE_MODEL_CAPABILITY),
  });
  const currentKeysOnWire =
    (method === "POST" && path === BROWSER_SECRET_RESPONSE_PATH) || isAgentProfileRoute(method, path);
  return JSON.stringify(
    decoded !== null && typeof decoded === "object" && !Array.isArray(decoded) && !currentKeysOnWire
      ? toWireAgentKeysObjectForPath(path, decoded)
      : decoded,
  );
}

function withBlockExtensions(
  capabilities: ReadonlySet<string>,
  source: unknown,
  encoded: TeamProtocolV2Json,
): TeamProtocolV2Json {
  if (capabilities.has(TEAM_UI_BLOCK_AUTO_ANSWER_CAPABILITY)) addUiBlockAutoAnswers(encoded, source);
  if (capabilities.has(TEAM_UI_BLOCK_VAULT_CAPABILITY)) addUiBlockVaultRequests(encoded, source);
  if (capabilities.has(TEAM_UI_BLOCK_LOCATION_CAPABILITY)) addUiBlockLocationRequests(encoded, source);
  if (capabilities.has(TEAM_NEAR_PAYMENT_CAPABILITY)) addNearPayments(encoded, source);
  if (capabilities.has(SKILL_LEARNING_CAPABILITY)) addSkillSuggestionNames(encoded, source);
  if (capabilities.has(TEAM_PROMPT_DETAIL_CAPABILITY)) addPromptQuestionDetails(encoded, source);
  if (capabilities.has(TEAM_ATTACHMENT_DIMENSIONS_CAPABILITY)) addAttachmentDimensions(encoded, source);
  return encoded;
}

export function forwardedResponseBody(
  method: string,
  path: string,
  status: number,
  body: unknown,
  peerCapabilities: ReadonlySet<string>,
  protocol: number,
): TeamProtocolV2Json {
  const sideRoute = teamSideRouteCodec(path);
  const responseOptions = {
    preserveSemanticTags: supportsTeamSemanticTags(peerCapabilities),
    historyExtent: peerCapabilities.has(TEAM_HISTORY_EXTENT_CAPABILITY),
    channelAttention: peerCapabilities.has(TEAM_CHANNEL_ATTENTION_CAPABILITY),
    channelIsolation: peerCapabilities.has(CHANNEL_ISOLATION_CAPABILITY),
    channelPicture: peerCapabilities.has(CHANNEL_PICTURE_CAPABILITY),
    channelBrowser: peerCapabilities.has(CHANNEL_BROWSER_CAPABILITY),
    channelSeenSubtasks: peerCapabilities.has(CHANNEL_SEEN_SUBTASKS_CAPABILITY),
    channelTaskWaits: peerCapabilities.has(CHANNEL_TASK_WAITS_CAPABILITY),
    mcpManyServers: peerCapabilities.has(MCP_MANY_SERVERS_CAPABILITY),
    providerManyAccounts: peerCapabilities.has(PROVIDER_MANY_ACCOUNTS_CAPABILITY),
    routineResultsWhatsApp: peerCapabilities.has(ROUTINE_RESULTS_WHATSAPP_CAPABILITY),
    storageWorkflowFiles: peerCapabilities.has(STORAGE_WORKFLOW_FILES_CAPABILITY),
    agentTaskUiBlocks: peerCapabilities.has(AGENT_TASK_UI_BLOCKS_CAPABILITY),
    uiBlocks: peerCapabilities.has(TEAM_UI_BLOCKS_CAPABILITY),
    subagents: peerCapabilities.has(TEAM_SUBAGENTS_CAPABILITY),
    promptMultiSelect: peerCapabilities.has(TEAM_PROMPT_MULTI_SELECT_CAPABILITY),
    videoGeneration: peerCapabilities.has(TEAM_VIDEO_GENERATION_CAPABILITY),
    memoryChanges: peerCapabilities.has(TEAM_MEMORY_CHANGES_CAPABILITY),
    usageTertiary: peerCapabilities.has(TEAM_USAGE_TERTIARY_CAPABILITY),
    usageGroups: peerCapabilities.has(TEAM_USAGE_GROUPS_CAPABILITY),
    usageReadFailed: peerCapabilities.has(TEAM_USAGE_READ_FAILED_CAPABILITY),
    agentPendingRuntime: peerCapabilities.has(AGENT_PENDING_RUNTIME_CAPABILITY),
    queueHold: peerCapabilities.has(QUEUE_HOLD_CAPABILITY),
    queueHoldSignIn: peerCapabilities.has(QUEUE_HOLD_SIGN_IN_CAPABILITY),
  };
  return withBlockExtensions(
    peerCapabilities,
    body,
    sideRoute
      ? sideRoute.response(path, status, body, responseOptions)
      : protocol >= TEAM_PROTOCOL_V10 && isCompatibilityRead(method, path, status)
        ? { ...decodeTeamProtocolSupportV10(body) }
        : peerCapabilities.has(TEAM_LONG_CAPABILITY_LISTS_CAPABILITY) && isCompatibilityRead(method, path, status)
          ? { ...decodeTeamProtocolSupportV9(body) }
          : responseEncoder(protocol)(method, path, status, body, responseOptions),
  );
}

export function forwardedEventFrame(event: unknown, sequence: number, peerCapabilities: ReadonlySet<string>): string {
  const sync = decodeSyncServerMessage(event);
  const channel =
    sync ??
    optionalTeamEvent(event, {
      agentTaskUiBlocks: peerCapabilities.has(AGENT_TASK_UI_BLOCKS_CAPABILITY),
    });
  let frame = encodeTeamProtocolV2Frame(
    channel
      ? decodeTeamProtocolV2EventFrame({ version: 2, type: "event", sequence, payload: channel })
      : (peerCapabilities.has(TEAM_OPEN_PROVIDERS_CAPABILITY)
          ? createTeamProtocolV8Event
          : peerCapabilities.has(TEAM_PI_MUSE_CAPABILITY)
            ? createTeamProtocolV7Event
            : peerCapabilities.has(TEAM_CURSOR_CLINE_CAPABILITY)
              ? createTeamProtocolV6Event
              : peerCapabilities.has(TEAM_LOCAL_PROVIDERS_CAPABILITY)
                ? createTeamProtocolV5Event
                : peerCapabilities.has("opencode")
                  ? createTeamProtocolV4Event
                  : createTeamProtocolV2Event)(sequence, event, {
          preserveSemanticTags: supportsTeamSemanticTags(peerCapabilities),
          preserveBrowserSecrets: peerCapabilities.has("browser-secret-handoff"),
          browserSignIn: peerCapabilities.has(BROWSER_SIGN_IN_CAPABILITY),
          browserVaultSkip: peerCapabilities.has(BROWSER_VAULT_SKIP_CAPABILITY),
          contextUsage: peerCapabilities.has(TEAM_CONTEXT_USAGE_CAPABILITY),
          backgroundWork: peerCapabilities.has(AGENT_BACKGROUND_WORK_CAPABILITY),
          usageTertiary: peerCapabilities.has(TEAM_USAGE_TERTIARY_CAPABILITY),
          usageGroups: peerCapabilities.has(TEAM_USAGE_GROUPS_CAPABILITY),
          usageReadFailed: peerCapabilities.has(TEAM_USAGE_READ_FAILED_CAPABILITY),
          agentPendingRuntime: peerCapabilities.has(AGENT_PENDING_RUNTIME_CAPABILITY),
          queueHold: peerCapabilities.has(QUEUE_HOLD_CAPABILITY),
          queueHoldSignIn: peerCapabilities.has(QUEUE_HOLD_SIGN_IN_CAPABILITY),
          errorLink: peerCapabilities.has(AGENT_ERROR_LINK_CAPABILITY),
          uiBlocks: peerCapabilities.has(TEAM_UI_BLOCKS_CAPABILITY),
          subagents: peerCapabilities.has(TEAM_SUBAGENTS_CAPABILITY),
          promptMultiSelect: peerCapabilities.has(TEAM_PROMPT_MULTI_SELECT_CAPABILITY),
          videoGeneration: peerCapabilities.has(TEAM_VIDEO_GENERATION_CAPABILITY),
          memoryChanges: peerCapabilities.has(TEAM_MEMORY_CHANGES_CAPABILITY),
        }),
  );
  if (peerCapabilities.has(TEAM_UI_BLOCK_AUTO_ANSWER_CAPABILITY)) frame = withUiBlockAutoAnswers(frame, event);
  if (peerCapabilities.has(TEAM_UI_BLOCK_VAULT_CAPABILITY)) frame = withUiBlockVaultRequests(frame, event);
  if (peerCapabilities.has(TEAM_UI_BLOCK_LOCATION_CAPABILITY)) frame = withUiBlockLocationRequests(frame, event);
  if (peerCapabilities.has(TEAM_NEAR_PAYMENT_CAPABILITY)) frame = withNearPayments(frame, event);
  if (peerCapabilities.has(SKILL_LEARNING_CAPABILITY)) frame = withSkillSuggestionNames(frame, event);
  if (peerCapabilities.has(TEAM_PROMPT_DETAIL_CAPABILITY)) frame = withPromptQuestionDetails(frame, event);
  if (peerCapabilities.has(TEAM_ATTACHMENT_DIMENSIONS_CAPABILITY)) frame = withAttachmentDimensions(frame, event);
  return frame;
}
