import { BERRY_AVATAR_GEOMETRY } from "@marion/brand/berry-avatar-geometry";
import { serverPlushHex } from "@marion/brand/bloub-avatar";
import type { AgentAvatarShape } from "@marion/contracts/agent-berry-avatar";
import type { ServerAppearance, ServerAppearanceShape } from "@marion/contracts/team-protocol/host-appearance-v1";
import type { JSX } from "@solidjs/web";
import { createMemo } from "solid-js";
import { cx } from "./utils";

const SERVER_BERRY_SHAPES: Readonly<Record<ServerAppearanceShape, AgentAvatarShape>> = {
  squircle: "marionberry",
  cercle: "blueberry",
  galet: "avocado",
  capsule: "banana",
  carre: "apple",
  losange: "gem",
  triangle: "strawberry",
  pentagone: "star",
  hexagone: "lemon",
  nuage: "cloud",
};

const STEM_COLOR = "#69864a";
const EYE_COLOR = "#fff9fc";
const SHADE = "#271034";

function mix(from: string, to: string, amount: number): string {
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

export function serverBerrySvg(shape: AgentAvatarShape, color: string): string {
  const geometry = BERRY_AVATAR_GEOMETRY[shape];
  const [stemX, stemY] = geometry.stem;
  const { y, dx, s } = geometry.eyes;
  const eyes = [-1, 1]
    .map((side) => {
      const x = 50 + side * dx;
      return `<ellipse cx="${x}" cy="${y}" rx="${4.6 * s}" ry="${7.5 * s}" transform="rotate(-15 ${x} ${y})" fill="${EYE_COLOR}"/>`;
    })
    .join("");
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -8 108 112">',
    '<defs><radialGradient id="b" gradientUnits="userSpaceOnUse" cx="38" cy="30" r="71" fx="33" fy="24">',
    `<stop offset="0" stop-color="${mix(color, "#ffffff", 0.32)}"/><stop offset="0.72" stop-color="${color}"/><stop offset="1" stop-color="${mix(color, SHADE, 0.28)}"/>`,
    "</radialGradient></defs>",
    `<g transform="translate(${stemX} ${stemY + 3}) rotate(-18)"><path d="M0 4C0-2 2-7 6-10" fill="none" stroke="${STEM_COLOR}" stroke-width="4" stroke-linecap="round"/><path d="M3-6Q6-14 16-11Q13-4 3-6Z" fill="${STEM_COLOR}"/></g>`,
    `<path fill="url(#b)" d="${geometry.d}"/>`,
    eyes,
    "</svg>",
  ].join("");
}

export interface ServerPlushLogoProps {
  seed: string;
  appearance?: ServerAppearance | null | undefined;
  class?: JSX.HTMLAttributes<HTMLImageElement>["class"];
}

export function ServerPlushLogo(props: ServerPlushLogoProps): JSX.Element {
  const source = createMemo(() => {
    const shape = SERVER_BERRY_SHAPES[props.appearance?.shape ?? "squircle"];
    const color = serverPlushHex(props.seed, props.appearance?.color);
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serverBerrySvg(shape, color))}`;
  });
  return (
    <img class={cx("ui-server-plush-logo", props.class)} src={source()} alt="" draggable={false} aria-hidden="true" />
  );
}
