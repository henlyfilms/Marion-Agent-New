import {
  APP_LOGO_EYES,
  APP_LOGO_LOBES,
  APP_LOGO_SHEEN,
  APP_LOGO_STEM,
  APP_LOGO_STEM_LEAF,
  APP_LOGO_STEM_STALK,
  APP_LOGO_STEM_TRANSFORM,
} from "@marion/brand/app-logo-shape";
import { APP_LOGO_COLOR_HEX, APP_LOGO_EYE_HEX } from "@marion/contracts/app-logo-color";

const BERRY_LIGHT = "#8f66ee";
const BERRY_SHADE = "#43209f";

export function recoveryPlushSvg(): string {
  const lobes = APP_LOGO_LOBES.map(([cx, cy, r]) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`).join("");
  const { rx, ry, tilt } = APP_LOGO_EYES;
  const eyes = [APP_LOGO_EYES.left, APP_LOGO_EYES.right]
    .map(
      (eye) =>
        `<ellipse cx="${eye.cx}" cy="${eye.cy}" rx="${rx}" ry="${ry}" transform="rotate(${tilt} ${eye.cx} ${eye.cy})"/>`,
    )
    .join("");
  return `<svg class="plush" viewBox="14 14 212 212" aria-hidden="true" focusable="false">
<defs>
<radialGradient id="plush-berry" gradientUnits="userSpaceOnUse" cx="${APP_LOGO_SHEEN.cx}" cy="${APP_LOGO_SHEEN.cy}" r="${APP_LOGO_SHEEN.r}"><stop offset="0" stop-color="${BERRY_LIGHT}"/><stop offset="0.72" stop-color="${APP_LOGO_COLOR_HEX.marionberry}"/><stop offset="1" stop-color="${BERRY_SHADE}"/></radialGradient>
</defs>
<g transform="${APP_LOGO_STEM_TRANSFORM}"><path d="${APP_LOGO_STEM_STALK}" fill="none" stroke="${APP_LOGO_STEM}" stroke-width="4" stroke-linecap="round"/><path d="${APP_LOGO_STEM_LEAF}" fill="${APP_LOGO_STEM}"/></g>
<g fill="url(#plush-berry)">${lobes}</g>
<g class="plush-eyes" fill="${APP_LOGO_EYE_HEX.marionberry}">${eyes}</g>
</svg>`;
}
