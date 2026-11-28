export interface BrowserViewViewport {
  width: number;
  height: number;
}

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
