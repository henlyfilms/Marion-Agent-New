import { SCREENSHOT_LIMITS } from "@openbot/contracts/ipc";

export type ScreenshotPickerMode = "recent" | "all";

type PickerKey = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

export function recentScreenshotIndex(event: PickerKey, mode: ScreenshotPickerMode, onPicker: boolean): number | null {
  if (mode !== "recent" || event.metaKey || event.ctrlKey || event.altKey) return null;
  if (event.key === "Enter") return onPicker && !event.shiftKey ? 0 : null;
  const number = Number.parseInt(event.key, 10);
  if (event.key.length !== 1 || !Number.isInteger(number)) return null;
  return number >= 1 && number <= SCREENSHOT_LIMITS.recent ? number - 1 : null;
}
