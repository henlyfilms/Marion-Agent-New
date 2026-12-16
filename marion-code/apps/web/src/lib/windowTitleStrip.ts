import type { WindowControlsSpace, WindowDragStrip } from "./marionAgentHostBridge";

const MIN_TITLE_STRIP_HEIGHT = 36;
const GAP_MARGIN = 8;
const NARROW_CONTROL_WIDTH = 64;
const MIN_GAP_WIDTH = 24;
const SETTLE_MS = 120;
const NEAR_STRIP_PX = 120;

const POPUPS = [
  "[role='menu']",
  "[role='listbox']",
  "[data-slot='menu-popup']",
  "[data-slot='select-popup']",
  "[data-slot='combobox-popup']",
  "[data-slot='popover-popup']",
  "[data-slot='toast']",
].join(", ");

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
  POPUPS,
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

interface Span {
  readonly left: number;
  readonly right: number;
}

export function freeTitleStripGaps(
  width: number,
  controls: readonly Span[],
): WindowDragStrip["gaps"] {
  const gaps: { left: number; width: number }[] = [];
  let free = 0;
  const close = (right: number) => {
    if (right - free >= MIN_GAP_WIDTH) gaps.push({ left: free, width: right - free });
  };
  for (const control of controls.toSorted((a, b) => a.left - b.left)) {
    close(Math.floor(control.left) - GAP_MARGIN);
    free = Math.max(free, Math.ceil(control.right) + GAP_MARGIN);
  }
  close(width);
  return gaps;
}

function readControls(height: number): Span[] {
  const controls: Span[] = [];
  for (const element of document.querySelectorAll<HTMLElement>(CONTROLS)) {
    const { left, right, top, bottom, width, height: tall } = element.getBoundingClientRect();
    if (width <= 1 || top >= height || bottom <= 0 || right <= 0 || left >= window.innerWidth)
      continue;
    const isSurface = tall > height * 3 && width > NARROW_CONTROL_WIDTH;
    if (isSurface && !element.matches(POPUPS)) continue;
    if (!element.matches(":disabled")) {
      const x = (Math.max(0, left) + Math.min(window.innerWidth, right)) / 2;
      const y = (Math.max(0, top) + Math.min(height, bottom)) / 2;
      if (!element.contains(document.elementFromPoint(x, y))) continue;
    }
    controls.push({ left, right });
  }
  return controls;
}

function readDragStrip(): WindowDragStrip {
  const probe = getComputedStyle(document.documentElement).getPropertyValue(
    "--workspace-topbar-height",
  );
  const height = Number.parseFloat(probe) || 0;
  return { height, gaps: freeTitleStripGaps(window.innerWidth, readControls(height)) };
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
