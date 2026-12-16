import type { WindowControlsSpace, WindowDragStrip } from "./marionAgentHostBridge";

const MIN_TITLE_STRIP_HEIGHT = 36;
const SAMPLE_STEP = 8;
const GAP_MARGIN = 10;
const MIN_GAP_WIDTH = 24;
const SETTLE_MS = 120;
const NEAR_STRIP_PX = 120;

const CONTROLS = [
  "a",
  "button",
  "input",
  "textarea",
  "select",
  "label",
  "summary",
  "[contenteditable]",
  "[draggable='true']",
  "[tabindex]:not([tabindex='-1'])",
  "[role='button']",
  "[role='tab']",
  "[role='separator']",
  "[role='menu']",
  "[role='listbox']",
  "[data-slot='menu-popup']",
  "[data-slot='select-popup']",
  "[data-slot='combobox-popup']",
  "[data-slot='popover-popup']",
  "[data-slot='toast']",
].join(", ");

export function applyWindowControlsSpace(controls: WindowControlsSpace): void {
  const { style } = document.documentElement;
  const stripHeight =
    controls.left + controls.right > 0
      ? `${Math.max(MIN_TITLE_STRIP_HEIGHT, controls.height)}px`
      : null;
  const set = (name: string, value: string | null) =>
    value === null ? style.removeProperty(name) : style.setProperty(name, value);
  set("--workspace-controls-left", controls.left > 0 ? `${controls.left}px` : null);
  set("--workspace-controls-right", controls.right > 0 ? `${controls.right}px` : null);
  set("--workspace-topbar-height", stripHeight);
  set("--marion-window-controls-height", stripHeight);
}

export function freeTitleStripGaps(
  width: number,
  isControlAt: (x: number) => boolean,
): WindowDragStrip["gaps"] {
  const gaps: { left: number; width: number }[] = [];
  let start: number | null = 0;
  const close = (end: number) => {
    if (start === null) return;
    const left = start === 0 ? 0 : start + GAP_MARGIN;
    const right = end >= width ? width : end - GAP_MARGIN;
    if (right - left >= MIN_GAP_WIDTH) gaps.push({ left, width: right - left });
    start = null;
  };
  for (let x = 0; x < width; x += SAMPLE_STEP) {
    if (isControlAt(x)) close(x);
    else start ??= x;
  }
  close(width);
  return gaps;
}

function readDragStrip(): WindowDragStrip {
  const probe = getComputedStyle(document.documentElement).getPropertyValue(
    "--workspace-topbar-height",
  );
  const height = Number.parseFloat(probe) || 0;
  const rows = [height * 0.2, height * 0.5, height * 0.8];
  const gaps = freeTitleStripGaps(window.innerWidth, (x) =>
    rows.some((y) => document.elementFromPoint(x, y)?.closest(CONTROLS) != null),
  );
  return { height, gaps };
}

export function reportWindowDragGaps(report: (strip: WindowDragStrip) => void): void {
  let sent = "";
  let timer: number | null = null;
  const measure = () => {
    timer = null;
    const strip = readDragStrip();
    const next = JSON.stringify(strip);
    if (next === sent) return;
    sent = next;
    report(strip);
  };
  const schedule = () => {
    timer ??= window.setTimeout(measure, SETTLE_MS);
  };
  const measureWhenNear = (event: PointerEvent) => {
    if (event.clientY > NEAR_STRIP_PX) return;
    schedule();
  };
  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  window.addEventListener("resize", schedule);
  document.addEventListener("transitionend", schedule, true);
  document.addEventListener("animationend", schedule, true);
  document.addEventListener("pointermove", measureWhenNear, { capture: true, passive: true });
  schedule();
}
