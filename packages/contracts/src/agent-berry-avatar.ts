export const AGENT_AVATAR_SHAPES = [
  "marionberry",
  "blueberry",
  "funkyberry",
  "strawberry",
  "raspberry",
  "cherry",
  "grapes",
  "apple",
  "pear",
  "peach",
  "lemon",
  "banana",
  "pineapple",
  "watermelon",
  "avocado",
  "heart",
  "star",
  "cloud",
  "ghost",
  "gem",
  "ufo",
  "cactus",
] as const;

export type AgentAvatarShape = (typeof AGENT_AVATAR_SHAPES)[number];

export const DEFAULT_AGENT_AVATAR_SHAPE: AgentAvatarShape = "marionberry";

export function agentAvatarShapeForId(id: string): AgentAvatarShape {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return AGENT_AVATAR_SHAPES[(hash >>> 0) % AGENT_AVATAR_SHAPES.length] ?? DEFAULT_AGENT_AVATAR_SHAPE;
}

export const DEFAULT_AGENT_AVATAR_STEM_COLOR = "#69864a";

export const AGENT_AVATAR_STEM_PRESETS = [
  "#69864a",
  "#3f7a3c",
  "#9bb85a",
  "#8a6236",
  "#c79a2e",
  "#d65a6a",
  "#4f7fae",
] as const;

const MARION_AVATAR_ALIASES: Readonly<Record<string, AgentAvatarShape>> = {
  blackberry: "marionberry",
  dewberry: "grapes",
  cloudberry: "cloud",
  boysenberry: "raspberry",
  loganberry: "raspberry",
  tayberry: "strawberry",
  olallieberry: "marionberry",
  mulberry: "grapes",
  thimbleberry: "raspberry",
  salmonberry: "peach",
  wineberry: "gem",
  huckleberry: "ufo",
  bilberry: "blueberry",
  lingonberry: "cherry",
  cranberry: "cherry",
  gooseberry: "lemon",
  currant: "blueberry",
  elderberry: "cactus",
  juneberry: "apple",
  honeyberry: "avocado",
  chokeberry: "ghost",
  snowberry: "cloud",
  rocket: "banana",
  cat: "peach",
  bunny: "pear",
  mushroom: "strawberry",
  robot: "pineapple",
  chip: "watermelon",
  gear: "lemon",
  sun: "apple",
  flower: "grapes",
  pyramid: "pear",
  drop: "avocado",
  bubble: "cherry",
  capsule: "banana",
  plus: "raspberry",
};

export function isAgentAvatarShape(value: unknown): value is AgentAvatarShape {
  return AGENT_AVATAR_SHAPES.some((shape) => shape === value);
}

export function normalizeAgentAvatarShape(value: unknown): AgentAvatarShape | null {
  if (typeof value !== "string") return null;
  const id = value.trim().toLowerCase();
  if (isAgentAvatarShape(id)) return id;
  return Object.hasOwn(MARION_AVATAR_ALIASES, id) ? (MARION_AVATAR_ALIASES[id] ?? null) : null;
}
