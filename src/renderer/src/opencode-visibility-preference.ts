import type { AgentProviderId } from "@marion/contracts/ipc";
import { createMemo, createSignal } from "solid-js";

const SHOW_OPENCODE_STORAGE_KEY = "marion:show-opencode";
const OPENCODE: AgentProviderId = "opencode";
const HIDDEN: readonly AgentProviderId[] = [OPENCODE];
const NONE: readonly AgentProviderId[] = [];

let unsavedPreference: boolean | undefined;

export function readShowOpenCode(): boolean {
  if (unsavedPreference !== undefined) return unsavedPreference;
  try {
    return window.localStorage.getItem(SHOW_OPENCODE_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function writeShowOpenCode(show: boolean): void {
  try {
    window.localStorage.setItem(SHOW_OPENCODE_STORAGE_KEY, String(show));
    unsavedPreference = undefined;
  } catch {
    unsavedPreference = show;
  }
}

const [showOpenCode, setShowOpenCodeSignal] = createSignal(typeof window === "undefined" ? false : readShowOpenCode());

function readStorageIntoSignal(event: StorageEvent): void {
  if (event.key !== null && event.key !== SHOW_OPENCODE_STORAGE_KEY) return;
  setShowOpenCodeSignal(readShowOpenCode());
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", readStorageIntoSignal);
  import.meta.hot?.dispose(() => {
    window.removeEventListener("storage", readStorageIntoSignal);
  });
}

export function useShowOpenCode(): () => boolean {
  return showOpenCode;
}

export function setShowOpenCode(show: boolean): void {
  writeShowOpenCode(show);
  setShowOpenCodeSignal(show);
}

export function createHiddenProviders(): () => readonly AgentProviderId[] {
  return createMemo(() => (showOpenCode() ? NONE : HIDDEN));
}
