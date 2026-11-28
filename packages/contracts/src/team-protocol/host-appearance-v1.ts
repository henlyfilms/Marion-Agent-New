import { isDynamicRecord, isString } from "../runtime-values";

export const HOST_APPEARANCE_CAPABILITY = "host-appearance-v1";

export const SERVER_APPEARANCE_SHAPES = [
  "squircle",
  "cercle",
  "galet",
  "capsule",
  "carre",
  "losange",
  "triangle",
  "pentagone",
  "hexagone",
  "nuage",
] as const;

export type ServerAppearanceShape = (typeof SERVER_APPEARANCE_SHAPES)[number];

export interface ServerAppearance {
  shape: ServerAppearanceShape;
  color: `#${string}` | null;
}

const COLOR_PATTERN = /^#[0-9a-f]{6}$/;

function isServerAppearanceShape(value: unknown): value is ServerAppearanceShape {
  return SERVER_APPEARANCE_SHAPES.some((shape) => shape === value);
}

export function isServerAppearanceColor(value: unknown): value is `#${string}` {
  return isString(value) && COLOR_PATTERN.test(value);
}

export function serverAppearanceOrNull(value: unknown): ServerAppearance | null {
  if (!isDynamicRecord(value) || !isServerAppearanceShape(value.shape)) return null;
  if (value.color !== null && !isServerAppearanceColor(value.color)) return null;
  return { shape: value.shape, color: value.color };
}

const HOST_APPEARANCE_EVENT = "host-appearance";

export interface HostAppearanceEvent {
  type: typeof HOST_APPEARANCE_EVENT;
  serverId: string;
  appearance: ServerAppearance | null;
}
