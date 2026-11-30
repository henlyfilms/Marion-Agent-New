import { Show } from "solid-js";

export type UsageWheelTone = "low" | "medium" | "high";

const LOW_LIMIT = 35;
const HIGH_LIMIT = 80;
const SLIVER = 3;
const CENTER = 10;
const RADIUS = 7.5;

export function usageWheelTone(percent: number): UsageWheelTone {
  const value = clampPercent(percent);
  if (value < LOW_LIMIT) return "low";
  return value < HIGH_LIMIT ? "medium" : "high";
}

export function clampPercent(value: number): number {
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 0;
}

export interface UsageWheelProps {
  percent: number | null;
  size?: "sm" | "md" | undefined;
  live?: boolean | undefined;
}

export function UsageWheel(props: UsageWheelProps) {
  const value = () => (props.percent === null ? null : clampPercent(props.percent));
  const shown = () => {
    const percent = value();
    if (percent === null || percent === 0) return 0;
    return Math.max(percent, SLIVER);
  };
  return (
    <svg
      class="usage-wheel"
      data-size={props.size ?? "sm"}
      data-live={props.live ? "" : undefined}
      data-unknown={value() === null ? "" : undefined}
      viewBox="0 0 20 20"
      aria-hidden="true"
    >
      <circle class="usage-wheel-track" cx={CENTER} cy={CENTER} r={RADIUS} pathLength={100} />
      <Show when={value() !== null}>
        <circle
          class="usage-wheel-arc"
          data-tone={usageWheelTone(value() ?? 0)}
          data-empty={shown() === 0 ? "" : undefined}
          cx={CENTER}
          cy={CENTER}
          r={RADIUS}
          pathLength={100}
          stroke-dasharray={`${shown()} 100`}
          transform={`rotate(-90 ${CENTER} ${CENTER})`}
        />
      </Show>
    </svg>
  );
}
