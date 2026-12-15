import { isBoundedString } from "./ipc-bounded-values";
import { isDynamicRecord, isOneOf } from "./runtime-values";

export const LIVE_TOOL_ID_LIMIT = 300;
export const LIVE_TOOL_COMMAND_LIMIT = 4096;
export const LIVE_TOOL_OUTPUT_LIMIT = 8192;

const LIVE_TOOL_STATUSES = ["running", "done", "failed"] as const;
type LiveToolStatus = (typeof LIVE_TOOL_STATUSES)[number];

export interface LiveToolProgress {
  id: string;
  startedAt: string;
  command: string;
  output: string;
  status: LiveToolStatus;
}

export function isLiveToolProgress(value: unknown): value is LiveToolProgress {
  return (
    isDynamicRecord(value) &&
    isBoundedString(value.id, LIVE_TOOL_ID_LIMIT) &&
    value.id !== "" &&
    isBoundedString(value.startedAt, 160) &&
    Number.isFinite(Date.parse(value.startedAt)) &&
    isBoundedString(value.command, LIVE_TOOL_COMMAND_LIMIT) &&
    isBoundedString(value.output, LIVE_TOOL_OUTPUT_LIMIT) &&
    isOneOf(LIVE_TOOL_STATUSES, value.status)
  );
}
