import { UI_MODE_STORAGE_KEY, type UiMode } from "@marion/contracts/ui-mode";
import { flush } from "solid-js";
import type { WindowPage } from "./features/window/window-page-context";

export { UI_MODE_STORAGE_KEY, type UiMode };

const ADVANCED_ONLY_PAGES: ReadonlySet<WindowPage> = new Set<WindowPage>([
  "workflows",
  "crm",
  "library",
  "schedule",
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

export const UI_MODE_TRANSITION_TYPE = "ui-mode-swap";

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export interface UiModeTransitionHost {
  visibilityState: DocumentVisibilityState;
  startViewTransition?(options: { types: string[]; update: () => void }): { ready: Promise<unknown> };
}

export function runUiModeTransition(
  apply: () => void,
  host: UiModeTransitionHost | undefined = typeof document === "undefined" ? undefined : document,
): void {
  if (
    !host ||
    typeof host.startViewTransition !== "function" ||
    host.visibilityState !== "visible" ||
    prefersReducedMotion()
  ) {
    apply();
    return;
  }
  const transition = host.startViewTransition({
    types: [UI_MODE_TRANSITION_TYPE],
    update: () => {
      apply();
      flush();
    },
  });
  transition.ready.catch(() => undefined);
}
