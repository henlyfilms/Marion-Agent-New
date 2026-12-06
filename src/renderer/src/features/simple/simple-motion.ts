import { createEffect, onCleanup, untrack } from "solid-js";

export const SIMPLE_EXIT_MS = 240;
export const SIMPLE_SWAP_MS = 400;
const PILL_MORPH_MS = 480;
const PILL_GHOST_MS = 190;
export const SIMPLE_IOS_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const EXIT_EASING = "cubic-bezier(0.4, 0, 1, 1)";
const VIEW_EASING = "cubic-bezier(0.2, 0, 0, 1)";
const SPRING_EASING =
  "linear(0, 0.063 2.6%, 0.247 5.9%, 0.512 10.4%, 0.739 15.2%, 0.886 20%, 0.968 25%, 1.009 30.4%, 1.024 36%, 1.022 43%, 1.011 52%, 1.003 64%, 1)";
const PILL_GHOST_CLASS = "simple-chat-pill-ghost";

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
  prepare?: (ghost: HTMLElement, element: HTMLElement, host: HTMLElement) => void;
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
      options.prepare?.(ghost, element, host);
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

interface PillSnapshot {
  width: number;
  content: DocumentFragment;
}

function pillSnapshot(pill: HTMLElement | null): PillSnapshot | null {
  if (!pill) return null;
  const content = document.createDocumentFragment();
  for (const child of pill.children) {
    if (!child.classList.contains(PILL_GHOST_CLASS)) content.append(child.cloneNode(true));
  }
  return { width: pill.getBoundingClientRect().width, content };
}

function morphPill(pill: HTMLElement, before: PillSnapshot | null): void {
  for (const stale of pill.querySelectorAll(`.${PILL_GHOST_CLASS}`)) stale.remove();
  const to = pill.getBoundingClientRect().width;
  if (before && before.width > 0 && Math.abs(before.width - to) > 1) {
    pill.animate([{ width: `${before.width}px` }, { width: `${to}px` }], {
      duration: PILL_MORPH_MS,
      easing: SPRING_EASING,
    });
  }
  if (before && before.content.childNodes.length > 0) {
    const ghost = document.createElement("span");
    ghost.className = PILL_GHOST_CLASS;
    ghost.setAttribute("aria-hidden", "true");
    ghost.append(before.content);
    pill.append(ghost);
    ghost.animate(
      [
        { opacity: 1, transform: "none" },
        { opacity: 0, transform: "translateY(-7px) scale(0.96)" },
      ],
      { duration: PILL_GHOST_MS, easing: EXIT_EASING, fill: "forwards" },
    );
    window.setTimeout(() => ghost.remove(), PILL_GHOST_MS);
  }
  for (const child of pill.children) {
    if (child.classList.contains(PILL_GHOST_CLASS) || !(child instanceof HTMLElement)) continue;
    child.animate(
      [
        { opacity: 0, transform: "translateY(7px) scale(0.96)" },
        { opacity: 1, transform: "none" },
      ],
      { duration: 380, delay: 110, easing: SIMPLE_IOS_EASING, fill: "backwards" },
    );
  }
}

export interface ViewSwapOptions {
  root: () => HTMLElement | undefined;
  agentId: () => string;
  view: () => string;
  enabled: () => boolean;
}

export function createSimpleAgentSwap(options: ViewSwapOptions): void {
  createEffect(
    () => {
      const agentId = options.agentId();
      const view = options.view();
      const enabled = options.enabled();
      const root = untrack(options.root);
      const pill = root?.querySelector<HTMLElement>(".simple-chat-pill") ?? null;
      return { agentId, view, enabled, before: enabled ? pillSnapshot(pill) : null };
    },
    (next, previous) => {
      const root = options.root();
      if (!previous || !root || !next.enabled || !previous.enabled || prefersReducedMotion()) return;
      if (next.view !== previous.view) {
        root
          .querySelector<HTMLElement>(".simple-main-panes")
          ?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: VIEW_EASING });
        return;
      }
      if (!next.agentId || !previous.agentId || next.agentId === previous.agentId) return;
      const pill = root.querySelector<HTMLElement>(".simple-chat-pill");
      if (pill && typeof pill.animate === "function") morphPill(pill, next.before);
      root.querySelector<HTMLElement>(".simple-main-panes .conversation-scroll")?.animate?.(
        [
          { opacity: 0, transform: "translateY(12px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: SIMPLE_SWAP_MS, easing: SIMPLE_IOS_EASING },
      );
    },
  );
}
