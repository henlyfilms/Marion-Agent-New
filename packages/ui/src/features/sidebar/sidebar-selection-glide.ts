import { createEffect, onCleanup } from "solid-js";
import { prefersReducedMotion } from "../../utils";

const GLIDE_EASING =
  "linear(0, 0.063 2.6%, 0.247 5.9%, 0.512 10.4%, 0.739 15.2%, 0.886 20%, 0.968 25%, 1.009 30.4%, 1.024 36%, 1.022 43%, 1.011 52%, 1.003 64%, 1)";
const GLIDE_MS = 380;
const HANDOFF_MS = 150;
const HANDOFF_LEAD_MS = 60;
const ACTIVE_ROW = ".agent-row-active";
const GLIDER_CLASS = "sidebar-selection-glider";
const GLIDING_ATTRIBUTE = "data-selection-gliding";

function visibleRow(element: Element | null): HTMLElement | null {
  return element instanceof HTMLElement && element.isConnected && element.offsetHeight > 0 ? element : null;
}

export interface SidebarSelectionGlideOptions {
  activeSelector?: string;
  rowOf?: (container: HTMLElement, key: string) => HTMLElement | null;
  handoff?: "fade" | "instant";
}

function placeGlider(host: HTMLElement, target: DOMRect): HTMLElement {
  const box = host.getBoundingClientRect();
  const glider = document.createElement("div");
  glider.className = GLIDER_CLASS;
  glider.setAttribute("aria-hidden", "true");
  Object.assign(glider.style, {
    top: `${target.top - box.top - host.clientTop + host.scrollTop}px`,
    left: `${target.left - box.left - host.clientLeft + host.scrollLeft}px`,
    width: `${target.width}px`,
    height: `${target.height}px`,
  });
  host.prepend(glider);
  return glider;
}

export function createSidebarSelectionGlide(
  host: () => HTMLElement | undefined,
  selection: () => string,
  options: SidebarSelectionGlideOptions = {},
) {
  const activeSelector = options.activeSelector ?? ACTIVE_ROW;
  let previousRow: HTMLElement | null = null;
  let previousKey: string | null = null;
  let handoffTimer = 0;
  let glideFrame = 0;
  let current: HTMLElement | null = null;

  function settle(container: HTMLElement, glider: HTMLElement): void {
    if (current !== glider) return;
    current = null;
    container.removeAttribute(GLIDING_ATTRIBUTE);
    glider.remove();
  }

  function fadeOut(container: HTMLElement, glider: HTMLElement): void {
    window.clearTimeout(handoffTimer);
    handoffTimer = window.setTimeout(() => {
      container.removeAttribute(GLIDING_ATTRIBUTE);
      glider
        .animate([{ opacity: 1 }, { opacity: 0 }], { duration: HANDOFF_MS, easing: "linear", fill: "forwards" })
        .finished.then(
          () => glider.remove(),
          () => glider.remove(),
        );
    }, GLIDE_MS - HANDOFF_LEAD_MS);
  }

  function glide(container: HTMLElement, from: DOMRect, row: HTMLElement): void {
    const to = row.getBoundingClientRect();
    if (Math.abs(from.top - to.top) < 1 && Math.abs(from.left - to.left) < 1) return;
    const glider = placeGlider(container, to);
    current = glider;
    container.setAttribute(GLIDING_ATTRIBUTE, "");
    const motion = glider.animate(
      [
        {
          transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)`,
          width: `${from.width}px`,
          height: `${from.height}px`,
        },
        { transform: "none", width: `${to.width}px`, height: `${to.height}px` },
      ],
      { duration: GLIDE_MS, easing: GLIDE_EASING },
    );
    if (options.handoff !== "instant") {
      fadeOut(container, glider);
      return;
    }
    motion.finished.then(
      () => settle(container, glider),
      () => settle(container, glider),
    );
  }

  function stopRunning(container: HTMLElement): DOMRect | undefined {
    const running = container.querySelector<HTMLElement>(`:scope > .${GLIDER_CLASS}`);
    const box = running?.getBoundingClientRect();
    running?.remove();
    current = null;
    container.removeAttribute(GLIDING_ATTRIBUTE);
    return box;
  }

  function followSelection(container: HTMLElement, key: string, lastTry: boolean): boolean {
    const row = visibleRow(container.querySelector(activeSelector));
    const known = previousRow?.isConnected ? previousRow : null;
    const from =
      known ?? (options.rowOf && previousKey !== null ? visibleRow(options.rowOf(container, previousKey)) : null);
    if (!lastTry && previousKey !== null && key !== previousKey && row !== null && row === from) return false;
    previousRow = row;
    previousKey = key;
    if (!row || !from || from === row || typeof row.animate !== "function") return true;
    if (prefersReducedMotion()) {
      stopRunning(container);
      return true;
    }
    const start = stopRunning(container) ?? from.getBoundingClientRect();
    glide(container, start, row);
    return true;
  }

  createEffect(
    () => [host(), selection()] as const,
    ([container, key]) => {
      window.cancelAnimationFrame(glideFrame);
      if (!container) return;
      if (followSelection(container, key, false)) return;
      glideFrame = window.requestAnimationFrame(() => followSelection(container, key, true));
    },
  );

  onCleanup(() => {
    window.cancelAnimationFrame(glideFrame);
    window.clearTimeout(handoffTimer);
  });
}
