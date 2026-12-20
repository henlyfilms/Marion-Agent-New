import { type AvatarColor, isAvatarColor } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import type { AppTextKey } from "@marion/i18n";
import { avatarHeadColor } from "../../bloub-avatar";
import type { AgentProfile } from "../../data";
import type { ChatMessageAuthor } from "./ChatMessageRow";

export const CHAT_BUBBLE_STYLES = ["solid", "tint", "classic"] as const;
export type ChatBubbleStyle = (typeof CHAT_BUBBLE_STYLES)[number];
export const DEFAULT_CHAT_BUBBLE_STYLE: ChatBubbleStyle = "solid";

export const CHAT_BUBBLE_STYLE_LABEL = {
  solid: "settings.bubbleStyle.solid",
  tint: "settings.bubbleStyle.tint",
  classic: "settings.bubbleStyle.classic",
} as const satisfies Record<ChatBubbleStyle, AppTextKey>;

export function isChatBubbleStyle(value: unknown): value is ChatBubbleStyle {
  return CHAT_BUBBLE_STYLES.some((style) => style === value);
}

export const CHAT_COLOR_SOURCES = ["mine", "agent"] as const;
export type ChatColorSource = (typeof CHAT_COLOR_SOURCES)[number];
export const AGENT_BUBBLE_SOURCES = ["theme", "agent"] as const;
export type AgentBubbleSource = (typeof AGENT_BUBBLE_SOURCES)[number];
const DEFAULT_OWN_BUBBLE_COLOR: AvatarColor = "#2f6fed";

export interface ChatColorPreference {
  ownBubble: ChatColorSource;
  ownText: AvatarColor | null;
  agentBubble: AgentBubbleSource;
  agentText: AvatarColor | null;
}

export const DEFAULT_CHAT_COLOR_PREFERENCE: ChatColorPreference = {
  ownBubble: "mine",
  ownText: null,
  agentBubble: "theme",
  agentText: null,
};

export const CHAT_COLOR_SOURCE_LABEL = {
  mine: "settings.chatColors.source.mine",
  agent: "settings.chatColors.source.agent",
} as const satisfies Record<ChatColorSource, AppTextKey>;

export const AGENT_BUBBLE_SOURCE_LABEL = {
  theme: "settings.chatColors.source.theme",
  agent: "settings.chatColors.source.agent",
} as const satisfies Record<AgentBubbleSource, AppTextKey>;

export function isChatColorPreference(value: unknown): value is ChatColorPreference {
  return (
    isDynamicRecord(value) &&
    CHAT_COLOR_SOURCES.some((source) => source === value.ownBubble) &&
    AGENT_BUBBLE_SOURCES.some((source) => source === value.agentBubble) &&
    (value.ownText === null || isAvatarColor(value.ownText)) &&
    (value.agentText === null || isAvatarColor(value.agentText))
  );
}

function agentFaceColor(agent: AgentProfile): AvatarColor | undefined {
  if (agent.avatarUrl !== null) return undefined;
  const color = avatarHeadColor(agent.avatarSeed, agent.avatarHue, agent.avatarColor ?? null).toLowerCase();
  return isAvatarColor(color) ? color : undefined;
}

export function ownMessageAuthor(input: {
  name: string;
  style: ChatBubbleStyle;
  agent: AgentProfile | undefined;
  chatColor: AvatarColor | undefined;
  colors?: ChatColorPreference | undefined;
}): ChatMessageAuthor {
  const colors = input.colors ?? DEFAULT_CHAT_COLOR_PREFERENCE;
  const textColor = colors.ownText ?? undefined;
  if (input.style === "classic") return { kind: "you", name: input.name, chatColor: input.chatColor, textColor };
  const agentColor =
    colors.ownBubble === "agent" && input.agent !== undefined ? agentFaceColor(input.agent) : undefined;
  const color = agentColor ?? input.chatColor ?? DEFAULT_OWN_BUBBLE_COLOR;
  return { kind: "you", name: input.name, chatColor: color, solidBubble: input.style === "solid", textColor };
}

export function agentMessageAuthor(input: {
  name: string;
  agent: AgentProfile | undefined;
  colors?: ChatColorPreference | undefined;
}): ChatMessageAuthor {
  const colors = input.colors ?? DEFAULT_CHAT_COLOR_PREFERENCE;
  const chatColor =
    colors.agentBubble === "agent" && input.agent !== undefined ? agentFaceColor(input.agent) : undefined;
  return {
    kind: "agent",
    name: input.name,
    agent: input.agent,
    ...(chatColor === undefined ? {} : { chatColor }),
    ...(colors.agentText === null ? {} : { textColor: colors.agentText }),
  };
}

function linearChannel(value: number): number {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

const MINIMUM_TEXT_CONTRAST = 4.5;
const GLASS_OPACITIES = [55, 80, 90, 95];

export function solidBubbleContrast(color: AvatarColor): { darkText: boolean; minOpacity: number } {
  const value = Number.parseInt(color.slice(1), 16);
  const red = (value >> 16) & 0xff;
  const green = (value >> 8) & 0xff;
  const blue = value & 0xff;
  const luminance = (r: number, g: number, b: number) =>
    0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
  const darkText = 1.05 / (luminance(red, green, blue) + 0.05) < MINIMUM_TEXT_CONTRAST;
  const minOpacity = GLASS_OPACITIES.find((percent) => {
    const alpha = percent / 100;
    const worstChannel = (channel: number) =>
      darkText ? Math.floor(channel * alpha) : Math.ceil(channel * alpha + 255 * (1 - alpha));
    const background = luminance(worstChannel(red), worstChannel(green), worstChannel(blue));
    const contrast = darkText ? (background + 0.05) / 0.05 : 1.05 / (background + 0.05);
    return contrast >= MINIMUM_TEXT_CONTRAST;
  });
  return { darkText, minOpacity: minOpacity ?? 100 };
}
