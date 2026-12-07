import type { SetPhoneAccessInput } from "@marion/contracts/ipc";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { PhoneAccess } from "../phone-access/phone-access";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { isObject } from "./validation";

function parseSetPhoneAccess(value: unknown): SetPhoneAccessInput {
  if (!isObject(value) || typeof value.enabled !== "boolean") throw new Error("Phone access needs an on or off value.");
  return { enabled: value.enabled };
}

export function phoneAccessIpcHandlers(phoneAccess: PhoneAccess): Pick<IpcGroupHandlers, "phoneAccess"> {
  return {
    phoneAccess: {
      getStatus: handler(() => runCauseEffect(phoneAccess.status())),
      setEnabled: payloadHandler(parseSetPhoneAccess, (input) => runCauseEffect(phoneAccess.setEnabled(input.enabled))),
      linkTailscale: handler(() => runCauseEffect(phoneAccess.linkTailscale())),
      resetPairing: handler(() => runCauseEffect(phoneAccess.resetPairing())),
    },
  };
}
