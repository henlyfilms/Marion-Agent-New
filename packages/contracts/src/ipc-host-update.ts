import { type ScheduledUpdateRestart, UPDATE_RESTART_MODES } from "./ipc-app-auth";
import { isDynamicRecord, isOneOf, isString } from "./runtime-values";

export function decodeScheduledUpdateRestart(value: unknown): ScheduledUpdateRestart {
  if (
    !isDynamicRecord(value) ||
    (value.requestedBy !== null && !isString(value.requestedBy)) ||
    !isOneOf(UPDATE_RESTART_MODES, value.mode) ||
    !Array.isArray(value.waitingFor) ||
    !value.waitingFor.every(isString)
  ) {
    throw new Error("Invalid scheduled restart.");
  }
  return { requestedBy: value.requestedBy, mode: value.mode, waitingFor: [...value.waitingFor] };
}
