import { type AttachScreenshotInput, type ListRecentScreenshotsInput, SCREENSHOT_LIMITS } from "@openbot/contracts/ipc";
import { isNumber } from "@openbot/contracts/runtime-values";
import { isObject, requireString } from "./validation";

export function parseListRecentScreenshots(value: unknown): ListRecentScreenshotsInput {
  if (!isObject(value) || !isNumber(value.limit) || !Number.isInteger(value.limit)) {
    throw new Error("Screenshot limit is required.");
  }
  if (value.limit < 1 || value.limit > SCREENSHOT_LIMITS.list) throw new Error("Screenshot limit is out of range.");
  return { limit: value.limit };
}

export function parseAttachScreenshot(value: unknown): AttachScreenshotInput {
  if (!isObject(value)) throw new Error("Screenshot is required.");
  const name = requireString(value.name, "Screenshot name", SCREENSHOT_LIMITS.nameLength);
  if (name === "." || name === ".." || /[/\\\0]/.test(name)) throw new Error("Screenshot name is not valid.");
  return { name };
}
