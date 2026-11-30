import { BERRY_AVATAR_GEOMETRY } from "@marion/brand/berry-avatar-geometry";
import type { AgentAvatarShape } from "@marion/contracts/agent-berry-avatar";
import { createUniqueId, For, Show } from "solid-js";
import { createWorkFx, WorkFxLayer } from "./WorkFx";

export interface BerryAvatarAppearance {
  shape: AgentAvatarShape;
  glow: boolean;
  stemColor: string | null;
}

export interface BerryAvatarProps extends BerryAvatarAppearance {
  color: string;
  working?: boolean | undefined;
  seed?: string | undefined;
  class?: string | undefined;
  style?: Record<string, string> | undefined;
}

const EYE_SIDES = [-1, 1] as const;
const BERRY_VIEW_BOX = "-5 -9 110 110";

export function BerryAvatar(props: BerryAvatarProps) {
  const gradientId = `berry-${createUniqueId()}`;
  const geometry = () => BERRY_AVATAR_GEOMETRY[props.shape];
  const style = () => ({ ...props.style, "--berry-avatar-glow": props.color });
  const fx = createWorkFx(
    () => props.working === true,
    () => props.seed ?? `${props.shape}${props.color}`,
    () => props.color,
  );
  return (
    <span
      class={`${props.class ?? ""} berry-avatar`}
      style={style()}
      data-avatar="berry"
      data-berry-shape={props.shape}
      data-glow={props.glow ? "true" : undefined}
      data-working={fx() ? "true" : undefined}
      data-eyes={fx()?.eyes}
      aria-hidden="true"
    >
      <Show when={fx()}>{(state) => <WorkFxLayer fx={state()} layer="back" />}</Show>
      <svg class="berry-avatar-svg" viewBox={BERRY_VIEW_BOX} aria-hidden="true">
        <defs>
          <radialGradient id={gradientId} gradientUnits="userSpaceOnUse" cx="38" cy="30" r="71" fx="33" fy="24">
            <stop offset="0" stop-color={`color-mix(in srgb, ${props.color}, white 32%)`} />
            <stop offset="0.72" stop-color={props.color} />
            <stop offset="1" stop-color={`color-mix(in srgb, ${props.color}, #271034 28%)`} />
          </radialGradient>
        </defs>
        <Show when={props.stemColor}>
          {(stemColor) => (
            <g transform={`translate(${geometry().stem[0]} ${geometry().stem[1] + 3}) rotate(-18)`}>
              <path d="M0 4C0-2 2-7 6-10" fill="none" stroke={stemColor()} stroke-width="4" stroke-linecap="round" />
              <path d="M3-6Q6-14 16-11Q13-4 3-6Z" fill={stemColor()} />
            </g>
          )}
        </Show>
        <path fill={`url(#${gradientId})`} d={geometry().d} />
        <g class="berry-avatar-eyes">
          <For each={EYE_SIDES}>
            {(side) => {
              const x = () => 50 + side * geometry().eyes.dx;
              const y = () => geometry().eyes.y;
              return (
                <ellipse
                  cx={x()}
                  cy={y()}
                  rx={4.6 * geometry().eyes.s}
                  ry={7.5 * geometry().eyes.s}
                  transform={`rotate(-15 ${x()} ${y()})`}
                />
              );
            }}
          </For>
        </g>
      </svg>
      <Show when={fx()}>{(state) => <WorkFxLayer fx={state()} layer="front" />}</Show>
    </span>
  );
}
