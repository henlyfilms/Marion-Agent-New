import { isExternalSessionReadInput, isExternalSessionReplyInput, parseExternalSessionId } from "@marion/contracts/ipc";
import { isBoolean, isString } from "@marion/contracts/runtime-values";
import type { ExternalSessions } from "../../backend/external-sessions/external-sessions";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";

function decodeWith<Value>(check: (value: unknown) => value is Value): (value: unknown) => Value {
  return (value) => {
    if (!check(value)) throw new Error("Invalid external session input.");
    return value;
  };
}

const decodeId = decodeWith((value): value is string => isString(value) && parseExternalSessionId(value) !== null);

export function externalSessionsIpcHandlers(
  externalSessions: ExternalSessions,
): Pick<IpcGroupHandlers, "externalSessions"> {
  return {
    externalSessions: {
      list: handler(() => externalSessions.list()),
      read: payloadHandler(decodeWith(isExternalSessionReadInput), (input) => externalSessions.read(input)),
      reply: payloadHandler(decodeWith(isExternalSessionReplyInput), (input) => externalSessions.reply(input)),
      stop: payloadHandler(decodeId, (id) => externalSessions.stop(id)),
      open: payloadHandler(decodeId, (id) => externalSessions.open(id)),
      setClaudeReplies: payloadHandler(decodeWith(isBoolean), (on) => externalSessions.setClaudeReplies(on)),
    },
  };
}
