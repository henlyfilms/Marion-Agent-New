export const APP_LOGO_SIZE = 240;
export const APP_LOGO_CORNER = 50;

export const APP_LOGO_TILE_TOP = "#1a1520";
export const APP_LOGO_TILE_BOTTOM = "#09070b";
export const APP_LOGO_STEM = "#69864a";

type Lobe = readonly [x: number, y: number, radius: number];

const BERRY_SCALE = 2.2;
const BERRY_CENTER = { x: 120, y: 125 } as const;
const BERRY_ORIGIN = { x: 48, y: 52 } as const;

function place(x: number, y: number): readonly [number, number] {
  return [
    round(BERRY_CENTER.x + BERRY_SCALE * (x - BERRY_ORIGIN.x)),
    round(BERRY_CENTER.y + BERRY_SCALE * (y - BERRY_ORIGIN.y)),
  ];
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

const BERRY_LOBES: readonly Lobe[] = [
  [33, 35, 19],
  [62, 34, 20],
  [25, 53, 18],
  [71, 51, 18],
  [45, 54, 24],
  [33, 69, 17],
  [59, 70, 18],
  [46, 81, 15],
];

export const APP_LOGO_LOBES: readonly Lobe[] = BERRY_LOBES.map(([x, y, r]) => {
  const [cx, cy] = place(x, y);
  return [cx, cy, round(r * BERRY_SCALE)] as const;
});

const STEM_BASE = place(49, 21.8);
const SHEEN_CENTER = place(38, 30);

export const APP_LOGO_SHEEN = { cx: SHEEN_CENTER[0], cy: SHEEN_CENTER[1], r: round(71 * BERRY_SCALE) } as const;

export const APP_LOGO_STEM_TRANSFORM = `translate(${STEM_BASE[0]} ${STEM_BASE[1]}) scale(${BERRY_SCALE}) rotate(-18)`;
export const APP_LOGO_STEM_STALK = "M0 4C0-2 2-7 6-10";
export const APP_LOGO_STEM_LEAF = "M3-6Q6-14 16-11Q13-4 3-6Z";

const EYE_LEFT = place(37.5, 53);
const EYE_RIGHT = place(62.5, 53);

export const APP_LOGO_EYES = {
  left: { cx: EYE_LEFT[0], cy: EYE_LEFT[1] },
  right: { cx: EYE_RIGHT[0], cy: EYE_RIGHT[1] },
  rx: round(4.14 * BERRY_SCALE),
  ry: round(6.75 * BERRY_SCALE),
  tilt: -15,
} as const;

export const APP_LOGO_BERRY_LIGHT_MIX = 0.25;
export const APP_LOGO_BERRY_SHADE = "#271034";
export const APP_LOGO_BERRY_SHADE_MIX = 0.28;

function mixHex(from: string, to: string, amount: number): string {
  const channels = (hex: string) => [1, 3, 5].map((index) => Number.parseInt(hex.slice(index, index + 2), 16));
  const start = channels(from);
  const end = channels(to);
  return `#${start
    .map((value, index) =>
      Math.round(value + ((end[index] ?? value) - value) * amount)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export interface AppLogoSvgColors {
  berry: string;
  eye: string;
  tile?: boolean;
  glow?: boolean;
}

function ellipse(eye: { cx: number; cy: number }, fill: string): string {
  const { rx, ry, tilt } = APP_LOGO_EYES;
  return `<ellipse cx="${eye.cx}" cy="${eye.cy}" rx="${rx}" ry="${ry}" transform="rotate(${tilt} ${eye.cx} ${eye.cy})" fill="${fill}"/>`;
}

export function appLogoSvg(colors: AppLogoSvgColors): string {
  const tile = colors.tile !== false;
  const glow = colors.glow !== false;
  const lobes = APP_LOGO_LOBES.map(([cx, cy, r]) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`).join("");
  const filter = glow ? ' filter="url(#marion-glow)"' : "";
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${APP_LOGO_SIZE}" height="${APP_LOGO_SIZE}" viewBox="0 0 ${APP_LOGO_SIZE} ${APP_LOGO_SIZE}">`,
    "<title>Marion Agent</title>",
    "<defs>",
    `<linearGradient id="marion-tile" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${APP_LOGO_TILE_TOP}"/><stop offset="1" stop-color="${APP_LOGO_TILE_BOTTOM}"/></linearGradient>`,
    `<radialGradient id="marion-berry" gradientUnits="userSpaceOnUse" cx="${APP_LOGO_SHEEN.cx}" cy="${APP_LOGO_SHEEN.cy}" r="${APP_LOGO_SHEEN.r}"><stop offset="0" stop-color="${mixHex(colors.berry, "#ffffff", APP_LOGO_BERRY_LIGHT_MIX)}"/><stop offset="0.72" stop-color="${colors.berry}"/><stop offset="1" stop-color="${mixHex(colors.berry, APP_LOGO_BERRY_SHADE, APP_LOGO_BERRY_SHADE_MIX)}"/></radialGradient>`,
    `<filter id="marion-glow" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB"><feDropShadow dx="0" dy="0" stdDeviation="5.3" flood-color="${colors.berry}" flood-opacity="0.85"/><feDropShadow dx="0" dy="0" stdDeviation="15" flood-color="${colors.berry}" flood-opacity="0.55"/></filter>`,
    `<clipPath id="marion-clip"><rect width="${APP_LOGO_SIZE}" height="${APP_LOGO_SIZE}" rx="${APP_LOGO_CORNER}"/></clipPath>`,
    "</defs>",
    tile
      ? `<rect width="${APP_LOGO_SIZE}" height="${APP_LOGO_SIZE}" rx="${APP_LOGO_CORNER}" fill="url(#marion-tile)"/><rect x="0.5" y="0.5" width="${APP_LOGO_SIZE - 1}" height="${APP_LOGO_SIZE - 1}" rx="${APP_LOGO_CORNER - 0.5}" fill="none" stroke="#ffffff" stroke-opacity="0.08"/>`
      : "",
    `<g clip-path="url(#marion-clip)"><g${filter}>`,
    `<g transform="${APP_LOGO_STEM_TRANSFORM}"><path d="${APP_LOGO_STEM_STALK}" fill="none" stroke="${APP_LOGO_STEM}" stroke-width="4" stroke-linecap="round"/><path d="${APP_LOGO_STEM_LEAF}" fill="${APP_LOGO_STEM}"/></g>`,
    `<g fill="url(#marion-berry)">${lobes}</g>`,
    ellipse(APP_LOGO_EYES.left, colors.eye),
    ellipse(APP_LOGO_EYES.right, colors.eye),
    "</g></g></svg>",
  ].join("");
}
