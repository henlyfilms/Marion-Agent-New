import type { BrowserLocation, BrowserPermissionAnswer, BrowserPermissionRequest } from "../ipc-browser";
import { isBoolean, isDynamicRecord, isNumber, isString } from "../runtime-values";

export const BROWSER_LOCATION_ACCURACY_LIMIT = 100_000;
const ANSWER_KEYS = new Set(["tabId", "requestId", "allow", "always", "location"]);
const LOCATION_KEYS = new Set(["latitude", "longitude", "accuracyMeters"]);

export type BrowserPermissionRequestState = {
  tabId: string;
  id: string;
  origin: string;
  permission: "geolocation";
};

export function browserPermissionRequests(
  tabs: readonly { id: string; permissionRequest?: BrowserPermissionRequest | undefined }[],
): BrowserPermissionRequestState[] {
  return tabs.flatMap((tab) => (tab.permissionRequest ? [{ tabId: tab.id, ...tab.permissionRequest }] : []));
}

export function browserPermissionSite(origin: string): string {
  return URL.canParse(origin) ? new URL(origin).host : origin;
}

function isBoundedNumber(value: unknown, min: number, max: number): value is number {
  return isNumber(value) && Number.isFinite(value) && value >= min && value <= max;
}

function decodeBrowserLocation(value: unknown): BrowserLocation {
  if (
    !isDynamicRecord(value) ||
    Object.keys(value).some((key) => !LOCATION_KEYS.has(key)) ||
    !isBoundedNumber(value.latitude, -90, 90) ||
    !isBoundedNumber(value.longitude, -180, 180) ||
    !(value.accuracyMeters === null || isBoundedNumber(value.accuracyMeters, 0, BROWSER_LOCATION_ACCURACY_LIMIT))
  )
    throw new Error("Invalid browser location.");
  return { latitude: value.latitude, longitude: value.longitude, accuracyMeters: value.accuracyMeters };
}

export function decodeBrowserPermissionAnswer(value: unknown): BrowserPermissionAnswer {
  if (!isDynamicRecord(value) || Object.keys(value).some((key) => !ANSWER_KEYS.has(key)) || !isBoolean(value.allow))
    throw new Error("Invalid browser permission answer.");
  const tabId = identifier(value.tabId);
  const requestId = identifier(value.requestId);
  if (!isString(tabId) || !isString(requestId)) throw new Error("Invalid browser permission answer.");
  if (value.location !== undefined && !value.allow) throw new Error("Invalid browser permission answer.");
  if (value.always !== undefined && (!isBoolean(value.always) || (value.always && !value.allow)))
    throw new Error("Invalid browser permission answer.");
  return {
    tabId,
    requestId,
    allow: value.allow,
    ...(value.always === true ? { always: true } : {}),
    ...(value.location === undefined ? {} : { location: decodeBrowserLocation(value.location) }),
  };
}

function identifier(value: unknown): string {
  if (!isString(value) || !value.length || value.length > 128) throw new Error("Invalid admin identifier.");
  return value;
}
