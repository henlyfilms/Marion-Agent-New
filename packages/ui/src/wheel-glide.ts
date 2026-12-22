import { prefersReducedMotion } from "./utils";

const NOTCH_WHEEL_DELTA = 120;
const LINE_PX = 16;
const GLIDE_TIME_MS = 90;
const LONGEST_STEP_MS = 34;
const ARRIVED_PX = 0.5;
const STOP_EVENTS = ["pointerdown", "keydown", "touchstart"] as const;

interface ChromiumWheelEvent extends WheelEvent {
  readonly wheelDeltaY?: number;
}

interface RowGlide {
  target: number;
  position: number;
  frame: number;
  stop: () => void;
}

const glides = new WeakMap<HTMLElement, RowGlide>();

export function isNotchedWheel(event: ChromiumWheelEvent): boolean {
  if (event.deltaMode !== WheelEvent.DOM_DELTA_PIXEL) return true;
  const delta = event.wheelDeltaY ?? 0;
  return delta !== 0 && delta % NOTCH_WHEEL_DELTA === 0;
}

function startGlide(row: HTMLElement): RowGlide {
  let last: number | undefined;
  const stop = () => {
    cancelAnimationFrame(glide.frame);
    for (const type of STOP_EVENTS) window.removeEventListener(type, stop, true);
    glides.delete(row);
  };
  const step = (now: number) => {
    const elapsed = Math.min(LONGEST_STEP_MS, Math.max(0, now - (last ?? now)));
    last = now;
    const left = glide.target - glide.position;
    glide.position =
      Math.abs(left) <= ARRIVED_PX ? glide.target : glide.target - left * Math.exp(-elapsed / GLIDE_TIME_MS);
    row.scrollLeft = glide.position;
    if (!row.isConnected || glide.position === glide.target) stop();
    else glide.frame = requestAnimationFrame(step);
  };
  const glide: RowGlide = {
    target: row.scrollLeft,
    position: row.scrollLeft,
    frame: requestAnimationFrame(step),
    stop,
  };
  for (const type of STOP_EVENTS) window.addEventListener(type, stop, true);
  glides.set(row, glide);
  return glide;
}

export function scrollRowByWheel(row: HTMLElement, event: WheelEvent): void {
  event.preventDefault();
  const rightToLeft = getComputedStyle(row).direction === "rtl";
  const pixels = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * LINE_PX : event.deltaY;
  const delta = rightToLeft ? -pixels : pixels;
  if (!isNotchedWheel(event) || prefersReducedMotion()) {
    glides.get(row)?.stop();
    row.scrollLeft += delta;
    return;
  }
  const glide = glides.get(row) ?? startGlide(row);
  const furthest = row.scrollWidth - row.clientWidth;
  const [first, end] = rightToLeft ? [-furthest, 0] : [0, furthest];
  glide.target = Math.min(end, Math.max(first, glide.target + delta));
}
