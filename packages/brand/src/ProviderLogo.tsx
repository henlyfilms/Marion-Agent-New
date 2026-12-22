import type { JSX } from "@solidjs/web";
import { createUniqueId } from "solid-js";
import { type ProviderLogoColor, type ProviderLogoVariant, providerLogoShape } from "./provider-logo-shape";

export type { ProviderLogoVariant } from "./provider-logo-shape";

export interface ProviderLogoProps {
  provider: ProviderLogoVariant;
  class?: JSX.SvgSVGAttributes<SVGSVGElement>["class"];
}

export function ProviderLogo(props: ProviderLogoProps) {
  const shape = () => providerLogoShape(props.provider);
  const gradientId = `provider-logo-${createUniqueId()}`;
  const fill = (color: ProviderLogoColor | undefined, index: number) =>
    color?.from ? `url(#${gradientId}-${index})` : color?.color;
  return (
    <svg class={props.class} viewBox={shape().viewBox} aria-hidden="true" data-provider={props.provider}>
      {shape().paths.map(({ color }, index) =>
        color?.from ? (
          <linearGradient
            id={`${gradientId}-${index}`}
            gradientUnits="userSpaceOnUse"
            x1={color.from[0]}
            y1={color.from[1]}
            x2={color.to[0]}
            y2={color.to[1]}
          >
            {color.stops.map((stop) => (
              <stop offset={stop.offset} stop-color={stop.color} stop-opacity={stop.opacity ?? 1} />
            ))}
          </linearGradient>
        ) : null,
      )}
      {shape().paths.map((path, index) => (
        <path
          d={path.d}
          opacity={path.opacity}
          fill={fill(path.color, index)}
          fill-rule={path.evenOdd ? "evenodd" : undefined}
        />
      ))}
    </svg>
  );
}
