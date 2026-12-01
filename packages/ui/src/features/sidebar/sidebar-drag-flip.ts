import { prefersReducedMotion } from "../../utils";

export interface SidebarFlipSnapshot {
  positions: Map<string, number>;
}

const FLIP_DURATION_MS = 220;
const FLIP_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const FLIP_MIN_DELTA_PX = 0.5;
const EDGE_ZONE_PX = 48;
const MAX_AUTO_SCROLL_PX = 12;

export function captureSidebarChatPositions(list: HTMLElement | undefined): SidebarFlipSnapshot {
  const positions = new Map<string, number>();
  if (!list) return { positions };
  for (const element of list.querySelectorAll<HTMLElement>("[data-chat-id]")) {
    const id = element.dataset.chatId;
    if (!id || element.offsetHeight <= 0) continue;
    positions.set(id, element.getBoundingClientRect().top);
  }
  return { positions };
}

export function computeSidebarFlipDeltas(
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
): Map<string, number> {
  const deltas = new Map<string, number>();
  for (const [id, beforeTop] of before) {
    const afterTop = after.get(id);
    if (afterTop === undefined) continue;
    const delta = beforeTop - afterTop;
    if (Math.abs(delta) >= FLIP_MIN_DELTA_PX) deltas.set(id, delta);
  }
  return deltas;
}

export function computeEdgeAutoScrollSpeed(
  clientY: number,
  bounds: { top: number; bottom: number; height: number },
): number {
  const edgeSize = Math.min(EDGE_ZONE_PX, bounds.height / 4);
  if (edgeSize <= 0) return 0;
  if (clientY < bounds.top + edgeSize) {
    const ratio = Math.min(1, Math.max(0, (bounds.top + edgeSize - clientY) / edgeSize));
    return -Math.max(1, Math.round(ratio * ratio * MAX_AUTO_SCROLL_PX));
  }
  if (clientY > bounds.bottom - edgeSize) {
    const ratio = Math.min(1, Math.max(0, (clientY - (bounds.bottom - edgeSize)) / edgeSize));
    return Math.max(1, Math.round(ratio * ratio * MAX_AUTO_SCROLL_PX));
  }
  return 0;
}

export function createSidebarDropFlipController() {
  let pendingFrame: number | null = null;
  let activeAnimations: Animation[] = [];

  function cancel(): void {
    if (pendingFrame !== null) {
      cancelAnimationFrame(pendingFrame);
      pendingFrame = null;
    }
    for (const animation of activeAnimations) animation.cancel();
    activeAnimations = [];
  }

  function settle(list: HTMLElement | undefined, snapshot: SidebarFlipSnapshot): void {
    cancel();
    if (!list || snapshot.positions.size === 0 || prefersReducedMotion()) return;
    pendingFrame = requestAnimationFrame(() => {
      pendingFrame = null;
      const after = captureSidebarChatPositions(list);
      const deltas = computeSidebarFlipDeltas(snapshot.positions, after.positions);
      if (deltas.size === 0) return;
      for (const element of list.querySelectorAll<HTMLElement>("[data-chat-id]")) {
        const id = element.dataset.chatId;
        if (!id) continue;
        const delta = deltas.get(id);
        if (delta === undefined || typeof element.animate !== "function") continue;
        const animation = element.animate(
          [{ transform: `translate3d(0, ${delta}px, 0)` }, { transform: "translate3d(0, 0, 0)" }],
          { duration: FLIP_DURATION_MS, easing: FLIP_EASING },
        );
        activeAnimations.push(animation);
        animation.onfinish = () => {
          activeAnimations = activeAnimations.filter((candidate) => candidate !== animation);
        };
      }
    });
  }

  return { cancel, settle };
}
