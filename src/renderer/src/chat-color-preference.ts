import {
  type ChatColorPreference,
  DEFAULT_CHAT_COLOR_PREFERENCE,
  isChatColorPreference,
} from "@marion/ui/features/conversation/own-bubble";
import { createSignal } from "solid-js";

const CHAT_COLOR_STORAGE_KEY = "marion:chat-colors";

let unsavedPreference: ChatColorPreference | undefined;

function decodeChatColors(value: unknown): ChatColorPreference {
  return isChatColorPreference(value) ? value : DEFAULT_CHAT_COLOR_PREFERENCE;
}

function readChatColors(): ChatColorPreference {
  if (unsavedPreference !== undefined) return unsavedPreference;
  try {
    const raw = window.localStorage.getItem(CHAT_COLOR_STORAGE_KEY);
    if (raw === null) return DEFAULT_CHAT_COLOR_PREFERENCE;
    return decodeChatColors(JSON.parse(raw));
  } catch {
    return DEFAULT_CHAT_COLOR_PREFERENCE;
  }
}

function writeChatColors(colors: ChatColorPreference): void {
  try {
    window.localStorage.setItem(CHAT_COLOR_STORAGE_KEY, JSON.stringify(colors));
    unsavedPreference = undefined;
  } catch {
    unsavedPreference = colors;
  }
}

const [chatColors, setChatColorsSignal] = createSignal(readChatColors());

function readStorageIntoSignal(event: StorageEvent): void {
  if (event.key !== null && event.key !== CHAT_COLOR_STORAGE_KEY) return;
  setChatColorsSignal(readChatColors());
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", readStorageIntoSignal);
  import.meta.hot?.dispose(() => {
    window.removeEventListener("storage", readStorageIntoSignal);
  });
}

export function useChatColors(): () => ChatColorPreference {
  return chatColors;
}

export function changeChatColors(change: Partial<ChatColorPreference>): void {
  const next = { ...chatColors(), ...change };
  writeChatColors(next);
  setChatColorsSignal(next);
}
