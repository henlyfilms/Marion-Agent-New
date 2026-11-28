import {
  type RecentScreenshot,
  type RecentScreenshotList,
  SCREENSHOT_LIMITS,
  SCREENSHOT_THUMBNAIL_PREFIXES,
} from "@openbot/contracts/ipc";
import { isBoolean, isDynamicRecord, isNumber, isString } from "@openbot/contracts/runtime-values";

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

function decodeThumbnailUrl(value: unknown): string | null {
  if (value === null) return null;
  if (!isString(value)) throw new Error("Invalid screenshot thumbnail.");
  const prefix = SCREENSHOT_THUMBNAIL_PREFIXES.find((candidate) => value.startsWith(candidate));
  if (!prefix || !BASE64.test(value.slice(prefix.length))) throw new Error("Invalid screenshot thumbnail.");
  return value;
}

function decodeScreenshotName(value: unknown): string {
  if (
    !isString(value) ||
    !value ||
    value.length > SCREENSHOT_LIMITS.nameLength ||
    value === "." ||
    value === ".." ||
    /[/\\\0]/.test(value)
  ) {
    throw new Error("Invalid screenshot name.");
  }
  return value;
}

function decodeRecentScreenshot(value: unknown): RecentScreenshot {
  if (
    !isDynamicRecord(value) ||
    !isNumber(value.modifiedAt) ||
    !Number.isFinite(value.modifiedAt) ||
    !isNumber(value.size) ||
    !Number.isInteger(value.size) ||
    value.size <= 0 ||
    value.size > SCREENSHOT_LIMITS.fileBytes
  ) {
    throw new Error("Invalid screenshot.");
  }
  return {
    name: decodeScreenshotName(value.name),
    modifiedAt: value.modifiedAt,
    size: value.size,
    thumbnailUrl: decodeThumbnailUrl(value.thumbnailUrl),
  };
}

export function decodeRecentScreenshotList(value: unknown): RecentScreenshotList {
  if (
    !isDynamicRecord(value) ||
    !isBoolean(value.available) ||
    !isString(value.folderName) ||
    value.folderName.length > SCREENSHOT_LIMITS.nameLength ||
    !Array.isArray(value.screenshots) ||
    value.screenshots.length > SCREENSHOT_LIMITS.list
  ) {
    throw new Error("Invalid screenshot list.");
  }
  return {
    available: value.available,
    folderName: value.folderName,
    screenshots: value.screenshots.map(decodeRecentScreenshot),
  };
}
