import { PHONE_ACCESS_TAILSCALE_STATES, type PhoneAccessStatus } from "@marion/contracts/ipc";
import { isBoolean, isDynamicRecord, isOneOf, isString } from "@marion/contracts/runtime-values";

function httpsUrlOrNull(value: unknown): string | null {
  if (value === null) return null;
  if (!isString(value)) throw new Error("Invalid phone access address.");
  let protocol = "";
  try {
    protocol = new URL(value).protocol;
  } catch {
    throw new Error("Invalid phone access address.");
  }
  if (protocol !== "https:") throw new Error("Invalid phone access address.");
  return value;
}

export function decodePhoneAccessStatus(value: unknown): PhoneAccessStatus {
  if (!isDynamicRecord(value)) throw new Error("Invalid phone access status.");
  const { enabled, serving, tailscale, url, pairingUrl, connectedDevices } = value;
  if (!isBoolean(enabled) || !isBoolean(serving)) throw new Error("Invalid phone access status.");
  if (!isOneOf(PHONE_ACCESS_TAILSCALE_STATES, tailscale)) throw new Error("Invalid phone access Tailscale state.");
  if (typeof connectedDevices !== "number" || !Number.isInteger(connectedDevices) || connectedDevices < 0)
    throw new Error("Invalid phone access device count.");
  return {
    enabled,
    serving,
    tailscale,
    url: httpsUrlOrNull(url),
    pairingUrl: httpsUrlOrNull(pairingUrl),
    connectedDevices,
  };
}
