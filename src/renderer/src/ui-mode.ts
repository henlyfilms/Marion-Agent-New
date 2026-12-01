import type { WindowPage } from "./features/window/window-page-context";

export type UiMode = "simple" | "advanced";

export const UI_MODE_STORAGE_KEY = "marion:ui-mode";

export const ADVANCED_ONLY_PAGES: ReadonlySet<WindowPage> = new Set<WindowPage>([
  "workflows",
  "crm",
  "library",
  "stats",
  "schedule",
  "sessions",
  "marketplace",
]);

export function parseUiMode(value: string | null | undefined): UiMode {
  return value === "simple" ? "simple" : "advanced";
}

export function readUiMode(storage?: Pick<Storage, "getItem"> | null): UiMode {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
    return parseUiMode(store?.getItem(UI_MODE_STORAGE_KEY));
  } catch {
    return "advanced";
  }
}

export function writeUiMode(mode: UiMode, storage?: Pick<Storage, "setItem"> | null): void {
  try {
    const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
    store?.setItem(UI_MODE_STORAGE_KEY, mode);
  } catch {}
}

export function isPageAllowedInUiMode(page: WindowPage, mode: UiMode): boolean {
  if (mode === "advanced") return true;
  return !ADVANCED_ONLY_PAGES.has(page);
}
