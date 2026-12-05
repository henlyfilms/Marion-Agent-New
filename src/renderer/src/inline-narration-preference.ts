import { createSignal } from "solid-js";

const INLINE_NARRATION_STORAGE_KEY = "marion:inline-narration";

let unsavedPreference: boolean | undefined;

export function readInlineNarration(): boolean {
  if (unsavedPreference !== undefined) return unsavedPreference;
  try {
    return window.localStorage.getItem(INLINE_NARRATION_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function writeInlineNarration(show: boolean): void {
  try {
    window.localStorage.setItem(INLINE_NARRATION_STORAGE_KEY, String(show));
    unsavedPreference = undefined;
  } catch {
    unsavedPreference = show;
  }
}

const [inlineNarration, setInlineNarrationSignal] = createSignal(
  typeof window === "undefined" ? false : readInlineNarration(),
);

function readStorageIntoSignal(event: StorageEvent): void {
  if (event.key !== null && event.key !== INLINE_NARRATION_STORAGE_KEY) return;
  setInlineNarrationSignal(readInlineNarration());
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", readStorageIntoSignal);
  import.meta.hot?.dispose(() => {
    window.removeEventListener("storage", readStorageIntoSignal);
  });
}

export function useInlineNarration(): () => boolean {
  return inlineNarration;
}

export function setInlineNarration(show: boolean): void {
  writeInlineNarration(show);
  setInlineNarrationSignal(show);
}
