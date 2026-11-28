import {
  decodeTeamProtocolV8CurrentEvent,
  decodeTeamProtocolV10WebRtcHttpResponse,
  encodeTeamProtocolV9WebRtcHttpRequest,
  type TeamProtocolV2EventFrame,
  type TeamProtocolV2Json,
} from "@openbot/contracts/team-protocol";
import { addAttachmentDimensions } from "@openbot/contracts/team-protocol/attachment-dimensions-v1";
import { addNearPayments } from "@openbot/contracts/team-protocol/near-payment-v1";
import { optionalTeamEvent, optionalTeamEventToCurrent } from "@openbot/contracts/team-protocol/optional-events";
import { addPromptQuestionDetails } from "@openbot/contracts/team-protocol/prompt-detail-v1";
import { teamSideRouteCodec } from "@openbot/contracts/team-protocol/side-routes";
import { addSkillSuggestionNames } from "@openbot/contracts/team-protocol/skill-learning-v1";
import { decodeSyncServerMessage, type SyncServerMessage } from "@openbot/contracts/team-protocol/sync-v1";
import { addUiBlockAutoAnswers } from "@openbot/contracts/team-protocol/ui-block-auto-answer-v1";
import { addUiBlockLocationRequests } from "@openbot/contracts/team-protocol/ui-block-location-v1";
import { addUiBlockVaultRequests } from "@openbot/contracts/team-protocol/ui-block-vault-v1";
import type { RemoteTeamEvent } from "./remote-peer";

export function encodeClientRequestBody(method: string, path: string, body: TeamProtocolV2Json): TeamProtocolV2Json {
  const sideRoute = teamSideRouteCodec(path);
  if (sideRoute)
    return sideRoute.request(path, body, {
      channelIsolation: true,
      channelPicture: true,
      channelBrowser: true,
      providerManyAccounts: true,
    });
  return encodeTeamProtocolV9WebRtcHttpRequest(method, path, body, {
    preserveSemanticTags: true,
    agentCreateModel: true,
  });
}

function withWireAttachmentDimensions<T>(decoded: T, wire: unknown): T {
  addAttachmentDimensions(decoded, wire);
  return decoded;
}

function withWireBlockExtensions<T>(blockExtensions: boolean, decoded: T, wire: unknown): T {
  if (blockExtensions) {
    addUiBlockAutoAnswers(decoded, wire);
    addUiBlockVaultRequests(decoded, wire);
    addUiBlockLocationRequests(decoded, wire);
    addNearPayments(decoded, wire);
    addSkillSuggestionNames(decoded, wire);
    addPromptQuestionDetails(decoded, wire);
  }
  return withWireAttachmentDimensions(decoded, wire);
}

export function decodeClientResponseBody(
  method: string,
  path: string,
  status: number,
  body: TeamProtocolV2Json,
  blockExtensions: boolean,
): TeamProtocolV2Json {
  const sideRoute = teamSideRouteCodec(path);
  if (sideRoute)
    return withWireAttachmentDimensions(
      sideRoute.response(path, status, body, {
        historyExtent: true,
        channelAttention: true,
        agentTaskUiBlocks: true,
        channelIsolation: true,
        channelPicture: true,
        channelBrowser: true,
        channelSeenSubtasks: true,
        channelTaskWaits: true,
        mcpManyServers: true,
        providerManyAccounts: true,
        routineResultsWhatsApp: true,
        storageWorkflowFiles: true,
      }),
      body,
    );
  return withWireBlockExtensions(
    blockExtensions,
    decodeTeamProtocolV10WebRtcHttpResponse(method, path, status, body),
    body,
  );
}

type ClientEventPayload =
  | { status: "sync"; message: SyncServerMessage }
  | { status: "known"; event: RemoteTeamEvent }
  | { status: "unknown" }
  | { status: "invalid" };

export function decodeClientEventFrame(frame: TeamProtocolV2EventFrame, blockExtensions: boolean): ClientEventPayload {
  if (frame.type !== "event") return { status: "invalid" };
  const sync = decodeSyncServerMessage(frame.payload);
  if (sync) return { status: "sync", message: sync };
  const channel = optionalTeamEvent(frame.payload, { agentTaskUiBlocks: true });
  const decoded = channel
    ? { status: "known" as const, event: optionalTeamEventToCurrent(channel) }
    : decodeTeamProtocolV8CurrentEvent(frame);
  if (decoded.status !== "known") return { status: decoded.status };
  return { status: "known", event: withWireBlockExtensions(blockExtensions, decoded.event, frame.payload) };
}
