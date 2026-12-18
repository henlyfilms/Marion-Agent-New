import { createEffect, onCleanup, untrack } from "solid-js";

export const SIMPLE_EXIT_MS = 240;
export const SIMPLE_IOS_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";

export function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

interface ScrollOffset {
  index: number;
  top: number;
  left: number;
}

interface ExitSnapshot {
  ghost: HTMLElement;
  offsets: ScrollOffset[];
  host: HTMLElement;
}

function scrollOffsets(element: HTMLElement): ScrollOffset[] {
  const offsets: ScrollOffset[] = [];
  for (const [index, node] of [element, ...element.querySelectorAll<HTMLElement>("*")].entries()) {
    if (node.scrollTop !== 0 || node.scrollLeft !== 0)
      offsets.push({ index, top: node.scrollTop, left: node.scrollLeft });
  }
  return offsets;
}

function restoreScroll(ghost: HTMLElement, offsets: readonly ScrollOffset[]): void {
  if (offsets.length === 0) return;
  const nodes = [ghost, ...ghost.querySelectorAll<HTMLElement>("*")];
  for (const offset of offsets) {
    const node = nodes[offset.index];
    if (!node) continue;
    node.scrollTop = offset.top;
    node.scrollLeft = offset.left;
  }
}

export interface ExitGhostOptions {
  open: () => boolean;
  element: () => HTMLElement | undefined;
  durationMs?: number;
}

function exitAnimationMs(element: HTMLElement, fallbackMs: number): number {
  if (typeof element.getAnimations !== "function") return fallbackMs;
  const remaining = element.getAnimations({ subtree: true }).map((animation) => {
    const timing = animation.effect?.getComputedTiming();
    const end = Number(timing?.endTime ?? 0);
    const now = Number(timing?.localTime ?? 0);
    return Number.isFinite(end) ? end - now : 0;
  });
  return remaining.length === 0 ? fallbackMs : Math.max(0, ...remaining);
}

export function createExitGhost(options: ExitGhostOptions): void {
  const duration = options.durationMs ?? SIMPLE_EXIT_MS;
  let active: { ghost: HTMLElement; timer: number } | undefined;

  const clear = () => {
    if (!active) return;
    window.clearTimeout(active.timer);
    active.ghost.remove();
    active = undefined;
  };

  createEffect(
    (): ExitSnapshot | null => {
      if (options.open()) return null;
      const element = untrack(options.element);
      const host = element?.parentElement;
      if (!element?.isConnected || !host || prefersReducedMotion()) return null;
      const ghost = element.cloneNode(true);
      if (!(ghost instanceof HTMLElement)) return null;
      return { ghost, offsets: scrollOffsets(element), host };
    },
    (snapshot) => {
      clear();
      if (!snapshot) return;
      const { ghost, offsets, host } = snapshot;
      ghost.setAttribute("data-closing", "");
      ghost.setAttribute("aria-hidden", "true");
      ghost.inert = true;
      host.append(ghost);
      restoreScroll(ghost, offsets);
      active = { ghost, timer: window.setTimeout(clear, exitAnimationMs(ghost, duration)) };
    },
  );

  onCleanup(clear);
}

const DOCK_IN_MS = 240;
const DOCK_OUT_MS = 110;
const DOCK_IN_DELAY_MS = 70;
const DOCK_IN_EASING = "cubic-bezier(0.2, 0, 0, 1)";

export interface DockCrossfadeOptions {
  layout: () => boolean;
  nav: () => HTMLElement | undefined;
  footer: () => HTMLElement | undefined;
}

export function createDockCrossfade(options: DockCrossfadeOptions): void {
  let running: Animation[] = [];
  let ghost: HTMLElement | undefined;

  const clear = () => {
    for (const animation of running) animation.cancel();
    running = [];
    ghost?.remove();
    ghost = undefined;
  };

  createEffect(
    () => {
      const layout = options.layout();
      const parts = untrack(() => [options.nav(), options.footer()]).flatMap((element) => (element ? [element] : []));
      return { layout, parts, copies: parts.map((element) => element.cloneNode(true)) };
    },
    ({ layout, parts, copies }, previous) => {
      clear();
      const host = parts.at(-1)?.parentElement;
      if (!previous || previous.layout === layout || !host || prefersReducedMotion()) return;
      const layer = document.createElement("div");
      layer.className = "simple-dock-ghost";
      layer.setAttribute("aria-hidden", "true");
      layer.inert = true;
      layer.append(...copies);
      host.append(layer);
      ghost = layer;
      const leave = layer.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: DOCK_OUT_MS,
        easing: DOCK_IN_EASING,
        fill: "forwards",
      });
      leave.addEventListener("finish", () => layer.remove(), { once: true });
      running = [
        leave,
        ...parts.map((element) =>
          element.animate([{ opacity: 0 }, { opacity: 1 }], {
            duration: DOCK_IN_MS,
            delay: DOCK_IN_DELAY_MS,
            easing: DOCK_IN_EASING,
            fill: "backwards",
          }),
        ),
      ];
    },
  );

  onCleanup(clear);
}
