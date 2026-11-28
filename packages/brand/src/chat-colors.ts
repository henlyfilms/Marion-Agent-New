import type { AvatarColor } from "@openbot/contracts/ipc";

export const CHAT_COLOR_PRESETS = [
  { id: "red", value: "#f75d59" },
  { id: "orange", value: "#eb7007" },
  { id: "yellow", value: "#e5a50a" },
  { id: "green", value: "#07b655" },
  { id: "cyan", value: "#0eafa2" },
  { id: "sky", value: "#06a8d3" },
  { id: "blue", value: "#4699fe" },
  { id: "indigo", value: "#8688ff" },
  { id: "violet", value: "#b474f4" },
  { id: "magenta", value: "#dc63c6" },
  { id: "pink", value: "#f05b93" },
] as const satisfies readonly { id: string; value: AvatarColor }[];

export type ChatColorPresetId = (typeof CHAT_COLOR_PRESETS)[number]["id"];

export type ChatBackgroundScheme = "light" | "dark";

export const CHAT_BACKGROUND_PRESETS = {
  light: [
    { id: "red", value: "#ffefed" },
    { id: "orange", value: "#fef0e9" },
    { id: "yellow", value: "#faf2e6" },
    { id: "green", value: "#ebf7ed" },
    { id: "cyan", value: "#e7f8f5" },
    { id: "sky", value: "#e7f6fd" },
    { id: "blue", value: "#ecf4ff" },
    { id: "indigo", value: "#f1f2ff" },
    { id: "violet", value: "#f6f1fe" },
    { id: "magenta", value: "#fceff8" },
    { id: "pink", value: "#ffeff3" },
  ],
  dark: [
    { id: "red", value: "#311b19" },
    { id: "orange", value: "#2f1d12" },
    { id: "yellow", value: "#2a200d" },
    { id: "green", value: "#152619" },
    { id: "cyan", value: "#0a2724" },
    { id: "sky", value: "#0c252e" },
    { id: "blue", value: "#162232" },
    { id: "indigo", value: "#1e2032" },
    { id: "violet", value: "#251d2f" },
    { id: "magenta", value: "#2c1b28" },
    { id: "pink", value: "#2f1a21" },
  ],
} as const satisfies Record<ChatBackgroundScheme, readonly { id: ChatColorPresetId; value: AvatarColor }[]>;
