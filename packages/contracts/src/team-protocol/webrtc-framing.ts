import { isBoolean, isDynamicRecord, isNumber, isString } from "../runtime-values";
import type { SyncClientMessage } from "./sync-v1";
import type { WorkflowSpotControl } from "./workflow-presence-v1";

export type TeamProtocolV2Json =
  | null
  | boolean
  | number
  | string
  | TeamProtocolV2Json[]
  | { [key: string]: TeamProtocolV2Json };

export type TeamProtocolV2EventFrame =
  | { version: 2; type: "event"; sequence: number; payload: TeamProtocolV2Json }
  | { version: 2; type: "event-ack"; throughSequence: number }
  | { version: 2; type: "event-reset"; nextSequence: number }
  | {
      version: 2;
      type: "event-control";
      control:
        | { type: "runtime-snapshot-request" }
        | { type: "team-typing"; botId: string | null; typing: boolean }
        | { type: "team-direct-typing"; recipientMemberId: string; typing: boolean }
        | WorkflowSpotControl
        | SyncClientMessage;
    };

export function decodeTeamProtocolV2Json(value: unknown): TeamProtocolV2Json {
  if (!isJson(value)) throw invalid("JSON value");
  return value;
}

function isJson(value: unknown, depth = 0): value is TeamProtocolV2Json {
  if (depth > 32) return false;
  if (value === null || isBoolean(value) || isString(value)) return true;
  if (isNumber(value)) return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 10_000 && value.every((item) => isJson(item, depth + 1));
  if (!isDynamicRecord(value) || Object.keys(value).length > 10_000) return false;
  return Object.values(value).every((item) => isJson(item, depth + 1));
}

function invalid(name: string): Error {
  return new Error(`Invalid Team protocol v2 ${name}.`);
}
