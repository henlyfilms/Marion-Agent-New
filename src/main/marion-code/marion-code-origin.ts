import type { MarionCodeStatus } from "@marion/contracts/ipc";

let readyOrigin: string | null = null;

export function rememberMarionCodeOrigin(status: MarionCodeStatus): void {
  if (status.state !== "ready" || status.url === null) {
    readyOrigin = null;
    return;
  }
  try {
    readyOrigin = new URL(status.url).origin;
  } catch {
    readyOrigin = null;
  }
}

export function embeddedMarionCodeOrigin(): string | null {
  return readyOrigin;
}
