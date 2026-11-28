import {
  APP_LOGO_EYES,
  APP_LOGO_LOBES,
  APP_LOGO_SHEEN,
  APP_LOGO_STEM,
  APP_LOGO_STEM_LEAF,
  APP_LOGO_STEM_STALK,
  APP_LOGO_STEM_TRANSFORM,
} from "@marion/brand/app-logo-shape";
import { createUniqueId, For } from "solid-js";
import { cx } from "./utils";

export type PlushMascotFace = "idle" | "wide" | "wink" | "happy";

const MASCOT_VIEW_BOX = "14 14 212 212";
const MASCOT_BERRY = { light: "#8f66ee", base: "#6233d9", shade: "#43209f" } as const;
const BALLS = [
  { light: "#8f66ee", base: "#6233d9", shade: "#43209f" },
  { light: "#7fa2ff", base: "#3d63e0", shade: "#26389a" },
  { light: "#ff86a8", base: "#e0436f", shade: "#9c1f45" },
] as const;
const EYE_SIDES = ["left", "right"] as const;

function BerryGradient(props: { id: string; colors: { light: string; base: string; shade: string } }) {
  return (
    <radialGradient
      id={props.id}
      gradientUnits="userSpaceOnUse"
      cx={APP_LOGO_SHEEN.cx}
      cy={APP_LOGO_SHEEN.cy}
      r={APP_LOGO_SHEEN.r}
    >
      <stop offset="0" stop-color={props.colors.light} />
      <stop offset="0.72" stop-color={props.colors.base} />
      <stop offset="1" stop-color={props.colors.shade} />
    </radialGradient>
  );
}

function MascotEye(props: { side: (typeof EYE_SIDES)[number] }) {
  const eye = APP_LOGO_EYES[props.side];
  return (
    <svg class="ui-plush-eye" data-side={props.side} viewBox={MASCOT_VIEW_BOX} aria-hidden="true">
      <ellipse
        cx={eye.cx}
        cy={eye.cy}
        rx={APP_LOGO_EYES.rx}
        ry={APP_LOGO_EYES.ry}
        transform={`rotate(${APP_LOGO_EYES.tilt} ${eye.cx} ${eye.cy})`}
        fill="var(--marion-berry-eye, #fff9fc)"
      />
    </svg>
  );
}

export function PlushMascot(props: { face?: PlushMascotFace; class?: string }) {
  const gradientId = `ui-plush-berry-${createUniqueId()}`;
  return (
    <span class={cx("ui-plush-mascot", props.class)} data-face={props.face ?? "idle"} aria-hidden="true">
      <span class="ui-plush-body">
        <svg class="ui-plush-body-image" viewBox={MASCOT_VIEW_BOX} aria-hidden="true">
          <defs>
            <BerryGradient id={gradientId} colors={MASCOT_BERRY} />
          </defs>
          <g transform={APP_LOGO_STEM_TRANSFORM}>
            <path d={APP_LOGO_STEM_STALK} fill="none" stroke={APP_LOGO_STEM} stroke-width="4" stroke-linecap="round" />
            <path d={APP_LOGO_STEM_LEAF} fill={APP_LOGO_STEM} />
          </g>
          <g fill={`url(#${gradientId})`}>
            <For each={APP_LOGO_LOBES}>{(lobe) => <circle cx={lobe[0]} cy={lobe[1]} r={lobe[2]} />}</For>
          </g>
        </svg>
        <span class="ui-plush-eyes">
          <For each={EYE_SIDES}>{(side) => <MascotEye side={side} />}</For>
        </span>
      </span>
    </span>
  );
}

function PlushBall(props: { colors: (typeof BALLS)[number] }) {
  const gradientId = `ui-plush-ball-${createUniqueId()}`;
  return (
    <svg class="ui-plush-ball" viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <radialGradient id={gradientId} cx="0.38" cy="0.32" r="0.7">
          <stop offset="0" stop-color={props.colors.light} />
          <stop offset="0.72" stop-color={props.colors.base} />
          <stop offset="1" stop-color={props.colors.shade} />
        </radialGradient>
      </defs>
      <circle cx="50" cy="52" r="44" fill={`url(#${gradientId})`} />
    </svg>
  );
}

export interface PlushLoaderProps {
  size?: number;
  layout?: "row" | "stack";
  label?: string;
  class?: string;
}

export function PlushLoader(props: PlushLoaderProps) {
  return (
    <span
      class={cx("ui-plush-loader", props.class)}
      data-layout={props.layout ?? "row"}
      style={{ "--ui-plush-size": `${props.size ?? 32}px` }}
      role="status"
      aria-label={props.label}
      aria-hidden={props.label ? undefined : "true"}
    >
      <PlushMascot />
      <span class="ui-plush-balls" aria-hidden="true">
        <For each={BALLS}>{(colors) => <PlushBall colors={colors} />}</For>
      </span>
    </span>
  );
}
