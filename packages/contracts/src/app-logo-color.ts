export const APP_LOGO_COLORS = [
  "marionberry",
  "cobalt",
  "rose",
  "terracotta",
  "gold",
  "green",
  "blue",
  "lavender",
  "pink",
  "beige",
  "gray",
  "white",
] as const;

export type AppLogoColor = (typeof APP_LOGO_COLORS)[number];

export const DEFAULT_APP_LOGO_COLOR: AppLogoColor = "marionberry";

export const APP_LOGO_COLOR_HEX = {
  marionberry: "#6233d9",
  cobalt: "#2f6fed",
  lavender: "#d6adf2",
  green: "#7cc68a",
  gold: "#dcba70",
  terracotta: "#cb9071",
  blue: "#84adde",
  rose: "#d99293",
  pink: "#dba3bd",
  beige: "#edcec3",
  gray: "#b4b4b4",
  white: "#fefdff",
} as const satisfies Record<AppLogoColor, `#${string}`>;

export const DEFAULT_APP_LOGO_EYE_HEX = "#fff9fc";

const LIGHT_BODY_EYE_HEX = "#040007";

export const APP_LOGO_EYE_HEX = {
  marionberry: DEFAULT_APP_LOGO_EYE_HEX,
  cobalt: DEFAULT_APP_LOGO_EYE_HEX,
  lavender: LIGHT_BODY_EYE_HEX,
  green: LIGHT_BODY_EYE_HEX,
  gold: LIGHT_BODY_EYE_HEX,
  terracotta: LIGHT_BODY_EYE_HEX,
  blue: LIGHT_BODY_EYE_HEX,
  rose: LIGHT_BODY_EYE_HEX,
  pink: LIGHT_BODY_EYE_HEX,
  beige: LIGHT_BODY_EYE_HEX,
  gray: LIGHT_BODY_EYE_HEX,
  white: LIGHT_BODY_EYE_HEX,
} as const satisfies Record<AppLogoColor, `#${string}`>;

export interface AppLogoColorPreference {
  color: AppLogoColor;
}

export type SetAppLogoColorPreferenceInput = AppLogoColorPreference;

export function isAppLogoColor(value: unknown): value is AppLogoColor {
  return APP_LOGO_COLORS.some((color) => color === value);
}
