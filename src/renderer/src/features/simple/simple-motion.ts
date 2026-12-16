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
      active = { ghost, timer: window.setTimeout(clear, duration) };
    },
  );

  onCleanup(clear);
}
