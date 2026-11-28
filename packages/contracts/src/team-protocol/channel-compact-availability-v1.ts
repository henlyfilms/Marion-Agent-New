import { isDynamicRecord } from "../runtime-values";

export const CHANNEL_COMPACT_AVAILABILITY_CAPABILITY = "channel-compact-availability-v1";

export interface ChannelCompactAvailability {
  available: boolean;
}

export function decodeChannelCompactAvailability(value: unknown): ChannelCompactAvailability {
  if (!isDynamicRecord(value) || typeof value.available !== "boolean")
    throw new Error("Invalid channel compact availability.");
  return { available: value.available };
}
