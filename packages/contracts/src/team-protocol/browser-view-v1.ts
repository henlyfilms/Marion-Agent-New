import { INPUT_LIMITS } from "../input-limits";
import { isBoundedString, isIdentifier } from "../ipc-bounded-values";
import { isDynamicRecord } from "../runtime-values";

export const TEAM_BROWSER_VIEW_CAPABILITY = "browser-view";
export const TEAM_BROWSER_VIEW_FRAME_POINT_CAPABILITY = "browser-view-frame-point";
export const TEAM_BROWSER_VIEW_CLIPBOARD_CAPABILITY = "browser-view-clipboard";

export const TEAM_BROWSER_VIEW_CURSOR_CAPABILITY = "browser-view-cursor";

export const TEAM_BROWSER_VIEW_VIEWPORT_CAPABILITY = "browser-view-viewport";

export interface BrowserViewViewport {
  width: number;
  height: number;
}

export const TEAM_BROWSER_VIEW_FRAME_SIZE_CAPABILITY = "browser-view-frame-size";

export const TEAM_BROWSER_VIEW_CONTEXT_MENU_CAPABILITY = "browser-view-context-menu";

export const TEAM_BROWSER_VIEW_PAGE_COPY_CAPABILITY = "browser-view-page-copy-v1";

export const TEAM_BROWSER_VIEW_DIALOG_CAPABILITY = "browser-view-dialog-v1";

export interface BrowserViewDialog {
  id: string;
  type: "alert" | "confirm";
  message: string;
}

const BROWSER_VIEW_CONTEXT_MENU_ITEMS = [
  "copy-link",
  "copy-image-address",
  "cut",
  "copy",
  "paste",
  "select-all",
] as const;
type BrowserViewContextMenuItem = (typeof BROWSER_VIEW_CONTEXT_MENU_ITEMS)[number];
export const BROWSER_VIEW_CONTEXT_MENU_URL_MAX_LENGTH = 2_048;

const BROWSER_VIEW_CURSORS = [
  "default",
  "pointer",
  "text",
  "vertical-text",
  "crosshair",
  "cell",
  "wait",
  "progress",
  "help",
  "move",
  "grab",
  "grabbing",
  "not-allowed",
  "zoom-in",
  "zoom-out",
  "ew-resize",
  "ns-resize",
  "nesw-resize",
  "nwse-resize",
  "col-resize",
  "row-resize",
  "none",
] as const;
export type BrowserViewCursor = (typeof BROWSER_VIEW_CURSORS)[number];

export interface BrowserViewContextMenu {
  items: BrowserViewContextMenuItem[];
  link?: string;
  image?: string;
}

export const BROWSER_VIEW_MAX_CLIPBOARD_TEXT = 100_000;

export interface BrowserViewSessionRequest {
  tabId: string;
}

export interface BrowserViewSessionResponse {
  id: string;
  tabId: string;
  streamPath: string;
}

export function isBrowserViewSessionsRoute(method: string, path: string): boolean {
  return method === "POST" && pathname(path) === "/v1/browser/view/sessions";
}

export function isBrowserViewSessionRoute(method: string, path: string): boolean {
  return method === "DELETE" && /^\/v1\/browser\/view\/sessions\/[^/]+$/u.test(pathname(path));
}

function browserViewStreamSessionId(path: string): string | null {
  const match = /^\/v1\/browser\/view\/sessions\/([A-Za-z0-9_-]{1,64})\/stream$/u.exec(pathname(path));
  return match?.[1] ?? null;
}

export function decodeBrowserViewSessionRequest(value: unknown): BrowserViewSessionRequest {
  if (!isDynamicRecord(value) || !isIdentifier(value.tabId)) throw new Error("Invalid browser view request.");
  return { tabId: value.tabId };
}

export function decodeBrowserViewSessionResponse(value: unknown): BrowserViewSessionResponse {
  if (
    !isDynamicRecord(value) ||
    !isIdentifier(value.id) ||
    !isIdentifier(value.tabId) ||
    !isBoundedString(value.streamPath, INPUT_LIMITS.browserUrl) ||
    browserViewStreamSessionId(value.streamPath) !== value.id
  ) {
    throw new Error("Invalid browser view response.");
  }
  return { id: value.id, tabId: value.tabId, streamPath: value.streamPath };
}

function pathname(path: string): string {
  return new URL(path, "http://openbot.invalid").pathname;
}
