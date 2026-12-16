import type { PhoneAccessStatus } from "@marion/contracts/ipc";

export function phoneSafeStatus(status: PhoneAccessStatus): PhoneAccessStatus {
  const { shortCode: _shortCode, ...rest } = status;
  return { ...rest, pairingUrl: null };
}
