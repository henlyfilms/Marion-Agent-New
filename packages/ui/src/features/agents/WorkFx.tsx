import { createEffect, createMemo, createSignal, For, Show } from "solid-js";

export const WORK_FX_STYLES = ["halo", "orbit", "comet", "ripple", "sparkle", "swirl"] as const;
export type WorkFxStyle = (typeof WORK_FX_STYLES)[number];
export type WorkFxLayerName = "back" | "front";

const FAMILIES = ["rainbow", "aurora", "neon", "candy"] as const;
type Family = (typeof FAMILIES)[number];
const EYES = ["scan", "peek", "blink"] as const;
type EyeMotion = (typeof EYES)[number];
const LEAVE_MS = 320;

export interface WorkFxState {
  style: WorkFxStyle;
  eyes: EyeMotion;
  spin: 1 | -1;
  colors: readonly string[];
  leaving: boolean;
}

interface Ring {
  tilt: number;
  squash: number;
  cy: number;
  r: number;
  period: number;
  arc: number;
  delay?: number;
}

type RingStyle = Exclude<WorkFxStyle, "ripple" | "sparkle">;

const RINGS: Readonly<Record<RingStyle, readonly Ring[]>> = {
  halo: [
    { tilt: -9, squash: 0.3, cy: 17, r: 44, period: 2.6, arc: 0.66 },
    { tilt: -9, squash: 0.3, cy: 17, r: 44, period: 2.6, arc: 0.2, delay: -1.3 },
  ],
  orbit: [
    { tilt: -22, squash: 0.34, cy: 52, r: 62, period: 2.3, arc: 0.5 },
    { tilt: -22, squash: 0.34, cy: 52, r: 62, period: 2.3, arc: 0.16, delay: -1.15 },
  ],
  comet: [
    { tilt: 26, squash: 0.52, cy: 52, r: 59, period: 1.7, arc: 0.55 },
    { tilt: 26, squash: 0.52, cy: 52, r: 59, period: 1.7, arc: 0.3, delay: -0.85 },
  ],
  swirl: [
    { tilt: 40, squash: 0.36, cy: 52, r: 60, period: 3.1, arc: 0.58 },
    { tilt: -40, squash: 0.36, cy: 52, r: 60, period: 3.7, arc: 0.52, delay: -1.5 },
  ],
};

const SPARKS: ReadonlyArray<readonly [x: number, y: number, scale: number]> = [
  [-6, 14, 1],
  [104, 22, 0.8],
  [96, 88, 0.7],
  [2, 80, 0.62],
  [50, -10, 0.9],
];
const STAR = "M0-9C1 -2 2 -1 9 0C2 1 1 2 0 9C-1 2 -2 1 -9 0C-2 -1 -1 -2 0 -9Z";

function hash(text: string): number {
  let value = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    value ^= text.charCodeAt(index);
    value = Math.imul(value, 16777619);
  }
  return value >>> 0;
}

function pick<T>(items: readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) throw new Error("The work animation list is empty.");
  return item;
}

function hueOf(color: string): { hue: number; saturation: number } {
  const match = /^#?([0-9a-f]{6})$/i.exec(color);
  const hex = match?.[1];
  if (!hex) return { hue: 280, saturation: 0 };
  const channel = (offset: number) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
  const red = channel(0);
  const green = channel(2);
  const blue = channel(4);
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;
  if (!delta) return { hue: 0, saturation: 0 };
  const sector =
    max === red ? ((green - blue) / delta) % 6 : max === green ? (blue - red) / delta + 2 : (red - green) / delta + 4;
  const lightness = (max + min) / 2;
  return { hue: (sector * 60 + 360) % 360, saturation: delta / (1 - Math.abs(2 * lightness - 1)) };
}

function familyColors(fill: string, family: Family, hueSeed: number): readonly string[] {
  const { hue: base, saturation } = hueOf(fill);
  const hue = saturation < 0.18 ? hueSeed : base;
  const color = (shift: number, sat = 92, light = 64) =>
    `hsl(${Math.round((hue + shift + 360) % 360)} ${sat}% ${light}%)`;
  switch (family) {
    case "rainbow":
      return [color(0), color(55), color(130), color(200), color(275)];
    case "aurora":
      return [color(-35, 88, 66), color(0), color(40, 95, 62), color(80, 90, 68)];
    case "neon":
      return [color(0, 100, 62), color(180, 100, 60), color(0, 100, 74)];
    case "candy":
      return [color(0, 95, 76), color(-60, 90, 72), color(60, 95, 74), color(0, 100, 86)];
  }
}

export function workFxFor(seed: string, fill: string): Omit<WorkFxState, "leaving"> {
  const value = hash(seed || "agent");
  const order = value % 997;
  const round = order + Math.floor(order / 6);
  return {
    style: pick(WORK_FX_STYLES, order),
    eyes: pick(EYES, round),
    spin: (value >>> 9) % 2 ? 1 : -1,
    colors: familyColors(fill, pick(FAMILIES, round), (value >>> 11) % 360),
  };
}

export function createWorkFx(working: () => boolean, seed: () => string, fill: () => string): () => WorkFxState | null {
  const [lingering, setLingering] = createSignal(false);
  createEffect(working, (active) => {
    if (active) {
      setLingering(true);
      return;
    }
    const timer = window.setTimeout(() => setLingering(false), LEAVE_MS);
    return () => window.clearTimeout(timer);
  });
  const look = createMemo(() => workFxFor(seed(), fill()));
  return () => (working() || lingering() ? { ...look(), leaving: !working() } : null);
}

function sweep(colors: readonly string[], arc: number): string {
  const start = (1 - arc) * 360;
  const stops = colors.map(
    (color, index) => `${color} ${(start + (arc * 360 * (index + 1)) / colors.length).toFixed(1)}deg`,
  );
  return `conic-gradient(from 0deg, transparent ${start.toFixed(1)}deg, ${stops.join(", ")})`;
}

function headOf(colors: readonly string[]): string {
  return colors[colors.length - 1] ?? "#ffffff";
}

function RingPlane(props: { ring: Ring; fx: WorkFxState }) {
  const planeStyle = () => ({
    left: "50%",
    top: `${props.ring.cy}%`,
    width: `${props.ring.r * 2}%`,
    height: `${props.ring.r * 2}%`,
    transform: `translate(-50%, -50%) rotate(${props.ring.tilt}deg) scale(${props.fx.spin}, ${props.ring.squash})`,
  });
  const turnStyle = () => ({
    "background-image": sweep(props.fx.colors, props.ring.arc),
    "--work-fx-head": headOf(props.fx.colors),
    "animation-duration": `${props.ring.period}s`,
    "animation-delay": `${props.ring.delay ?? 0}s`,
  });
  return (
    <span class="work-fx-plane" style={planeStyle()}>
      <span class="work-fx-turn work-fx-turn-glow" style={turnStyle()} />
      <span class="work-fx-turn" style={turnStyle()} />
    </span>
  );
}

function Ripples(props: { fx: WorkFxState }) {
  return (
    <span
      class="work-fx-plane"
      style={{ left: "50%", top: "88%", width: "96%", height: "96%", transform: "translate(-50%, -50%) scale(1, 0.3)" }}
    >
      <For each={props.fx.colors.slice(0, 3)}>
        {(color, index) => (
          <span class="work-fx-ripple" style={{ "--work-fx-head": color, "animation-delay": `${index() * 0.7}s` }} />
        )}
      </For>
    </span>
  );
}

function Sparks(props: { fx: WorkFxState; layer: WorkFxLayerName }) {
  const shown = () =>
    SPARKS.map((spark, index) => ({ spark, index })).filter(
      ({ index }) => (index % 2 === 0) === (props.layer === "back"),
    );
  return (
    <For each={shown()}>
      {(entry) => (
        <span
          class="work-fx-star"
          style={{
            left: `${entry.spark[0]}%`,
            top: `${entry.spark[1]}%`,
            "--work-fx-star": String(entry.spark[2]),
            "animation-delay": `${entry.index * 0.34}s`,
            color: pick(props.fx.colors, entry.index),
          }}
        >
          <svg viewBox="-10 -10 20 20" aria-hidden="true">
            <path d={STAR} fill="currentColor" />
          </svg>
        </span>
      )}
    </For>
  );
}

function isRingStyle(style: WorkFxStyle): style is RingStyle {
  return style !== "ripple" && style !== "sparkle";
}

export function WorkFxLayer(props: { fx: WorkFxState; layer: WorkFxLayerName }) {
  const rings = () => (isRingStyle(props.fx.style) ? RINGS[props.fx.style] : []);
  return (
    <span
      class={`work-fx work-fx-${props.layer} work-fx-${props.fx.style}`}
      data-leaving={props.fx.leaving ? "true" : undefined}
      style={{ "--work-fx-head": headOf(props.fx.colors) }}
      aria-hidden="true"
    >
      <For each={rings()}>{(ring) => <RingPlane ring={ring} fx={props.fx} />}</For>
      <Show when={props.fx.style === "ripple"}>
        <Ripples fx={props.fx} />
      </Show>
      <Show when={props.fx.style === "sparkle"}>
        <Sparks fx={props.fx} layer={props.layer} />
      </Show>
    </span>
  );
}
