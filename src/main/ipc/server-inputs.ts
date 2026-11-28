import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { UpdateHostIdentityInput } from "@openbot/contracts/ipc";
import { type ServerAppearance, serverAppearanceOrNull } from "@openbot/contracts/team-protocol/host-appearance-v1";
import { parseAvatarImage } from "./avatar-inputs";
import { isObject, requireString } from "./validation";

export function parseHostIdentity(value: unknown): UpdateHostIdentityInput {
  if (!isObject(value)) throw new Error("Host identity is required.");
  if (value.serverName === undefined && value.logo === undefined && value.appearance === undefined) {
    throw new Error("A host identity change is required.");
  }
  const serverName =
    value.serverName === undefined ? undefined : requireString(value.serverName, "serverName", INPUT_LIMITS.serverName);
  if (serverName !== undefined && serverName.trim().length < INPUT_LIMITS.serverNameMin) {
    throw new Error(`Server name must contain at least ${INPUT_LIMITS.serverNameMin} characters.`);
  }
  return {
    ...(serverName === undefined ? {} : { serverName }),
    ...(value.logo === undefined ? {} : { logo: parseAvatarImage(value.logo) }),
    ...(value.appearance === undefined ? {} : { appearance: parseServerAppearance(value.appearance) }),
  };
}

function parseServerAppearance(value: unknown): ServerAppearance | null {
  if (value === null) return null;
  const appearance = serverAppearanceOrNull(value);
  if (!appearance) throw new Error("Invalid server appearance.");
  return appearance;
}
