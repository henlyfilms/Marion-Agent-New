import { INPUT_LIMITS } from "./input-limits";
import type { ConversationMessage } from "./ipc-conversation-messages";
import type { StorageDisk } from "./ipc-storage";
import { slugifyTeamServerName } from "./validation";

const HOSTED_SERVER_BASE_IMAGE_GB = 22;

const GB = 1024 ** 3;

export function hostedPlanDisk(disk: StorageDisk, storageGb: number): StorageDisk {
  const { freeBytes, totalBytes } = disk;
  if (freeBytes === null || totalBytes === null) return disk;
  const planBytes = storageGb * GB;
  const userBytes = disk.userBytes ?? Math.max(0, totalBytes - freeBytes - HOSTED_SERVER_BASE_IMAGE_GB * GB);
  return { freeBytes: Math.max(0, Math.min(freeBytes, planBytes - userBytes)), totalBytes: planBytes };
}

function parseHostedServerName(value: string): string | null {
  const name = value.trim();
  if (name.length < INPUT_LIMITS.serverNameMin || name.length > INPUT_LIMITS.serverName || /\p{Cc}/u.test(name)) {
    return null;
  }
  return slugifyTeamServerName(name).length >= INPUT_LIMITS.serverNameMin ? name : null;
}

const SERVER_INSTALL_ITEM_TYPE_PREFIX = "server-install:";

export interface ServerInstallEvent {
  expiresAt: number;
  name: string | null;
}

export function serverInstallEvent(message: ConversationMessage): ServerInstallEvent | null {
  if (message.author !== "system" || message.source !== "system" || message.status !== "completed") return null;
  if (!message.itemType?.startsWith(SERVER_INSTALL_ITEM_TYPE_PREFIX)) return null;
  const match = /^([0-9]{1,16}):(.*)$/su.exec(message.itemType.slice(SERVER_INSTALL_ITEM_TYPE_PREFIX.length));
  if (!match?.[1] || match[2] === undefined) return null;
  const expiresAt = Number(match[1]);
  if (!Number.isSafeInteger(expiresAt)) return null;
  if (!match[2]) return { expiresAt, name: null };
  try {
    return { expiresAt, name: parseHostedServerName(decodeURIComponent(match[2])) };
  } catch {
    return null;
  }
}
