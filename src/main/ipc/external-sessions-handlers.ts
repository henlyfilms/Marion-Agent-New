import {
  isExternalSessionContinueInput,
  isExternalSessionListInput,
  isExternalSessionReadInput,
  isExternalSessionThreadInput,
  isExternalSessionUpdateInput,
  parseExternalSessionId,
} from "@marion/contracts/ipc";
import { isString } from "@marion/contracts/runtime-values";
import type { ExternalSessions } from "../../backend/external-sessions/external-sessions";
import type { DesktopSessionContinuer } from "../marion-code/desktop-session-continuer";
import type { DesktopSessionOverrides } from "../marion-code/desktop-session-overrides";
import { type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";

function decodeWith<Value>(check: (value: unknown) => value is Value): (value: unknown) => Value {
  return (value) => {
    if (!check(value)) throw new Error("Invalid external session input.");
    return value;
  };
}

const decodeId = decodeWith((value): value is string => isString(value) && parseExternalSessionId(value) !== null);

export function externalSessionsIpcHandlers(
  externalSessions: ExternalSessions,
  continuer: DesktopSessionContinuer,
  overrides: DesktopSessionOverrides,
): Pick<IpcGroupHandlers, "externalSessions"> {
  return {
    externalSessions: {
      list: payloadHandler(decodeWith(isExternalSessionListInput), async (input) => {
        await continuer.checkThreads();
        return externalSessions.list(input);
      }),
      read: payloadHandler(decodeWith(isExternalSessionReadInput), (input) => externalSessions.read(input)),
      continue: payloadHandler(decodeWith(isExternalSessionContinueInput), (input) =>
        continuer.continue(externalSessions, input),
      ),
      open: payloadHandler(decodeId, (id) => externalSessions.open(id)),
      update: payloadHandler(decodeWith(isExternalSessionUpdateInput), (input) => overrides.update(input)),
      thread: payloadHandler(decodeWith(isExternalSessionThreadInput), (input) =>
        continuer.thread(externalSessions, input),
      ),
      copy: payloadHandler(decodeId, (id) => continuer.copy(externalSessions, id)),
      takeOver: payloadHandler(decodeId, (id) => continuer.takeOver(externalSessions, id)),
    },
  };
}
