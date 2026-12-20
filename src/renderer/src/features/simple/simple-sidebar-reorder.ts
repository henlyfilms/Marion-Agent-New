import { createSignal, onCleanup } from "solid-js";
import type { SimpleSidebarMove } from "./simple-sidebar-order";

const MOUSE_DRAG_DISTANCE_PX = 6;
const TOUCH_HOLD_MS = 360;
const CLICK_SUPPRESS_MS = 300;
const EDGE_SCROLL_PX = 48;
const SETTLE_MS = 260;
const SETTLE_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const RESHAPE_PX = 8;
const RESHAPE_START_OPACITY = 0.2;

const SIMPLE_REORDER_ATTRIBUTE = "data-reorder-id";
const SIMPLE_REORDER_STATIC_ATTRIBUTE = "data-reorder-static";

interface Slot {
  element: HTMLElement;
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Gesture {
  list: HTMLElement;
  item: HTMLElement;
  id: string;
  pointerId: number;
  pointerType: string;
  startX: number;
  startY: number;
  x: number;
  y: number;
  scrollStart: number;
  slots: Slot[];
  active: boolean;
  timer?: number;
  frame?: number;
  drop?: SimpleSidebarMove;
}

export interface SimpleReorderOptions {
  disabled: () => boolean;
  scroller: () => HTMLElement | undefined;
  onMove: (move: SimpleSidebarMove) => void;
}

function reduceMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function itemsOf(list: HTMLElement): HTMLElement[] {
  return [...list.querySelectorAll<HTMLElement>(`[${SIMPLE_REORDER_ATTRIBUTE}]`)].filter(
    (element) =>
      element.parentElement?.closest(`[${SIMPLE_REORDER_ATTRIBUTE}]`) === null && element.closest("[inert]") === null,
  );
}

function slotOf(element: HTMLElement, scrollTop: number): Slot {
  const rect = element.getBoundingClientRect();
  return {
    element,
    id: element.getAttribute(SIMPLE_REORDER_ATTRIBUTE) ?? "",
    x: rect.left,
    y: rect.top + scrollTop,
    width: rect.width,
    height: rect.height,
  };
}

const SLIDE_ID = "simple-list-slide";

export function reorderItemRects(root: HTMLElement): Map<string, DOMRect> {
  return new Map(
    itemsOf(root).map((element) => [
      element.getAttribute(SIMPLE_REORDER_ATTRIBUTE) ?? "",
      element.getBoundingClientRect(),
    ]),
  );
}

export function slideReorderItems(root: HTMLElement, before: ReadonlyMap<string, DOMRect>, durationMs = SETTLE_MS) {
  if (reduceMotion()) return;
  const items = itemsOf(root);
  for (const element of items) {
    for (const animation of element.getAnimations?.() ?? []) if (animation.id === SLIDE_ID) animation.cancel();
  }
  for (const element of items) {
    const from = before.get(element.getAttribute(SIMPLE_REORDER_ATTRIBUTE) ?? "");
    if (!from) continue;
    const to = element.getBoundingClientRect();
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
    const reshaped = Math.abs(from.width - to.width) > RESHAPE_PX;
    element.animate?.(
      [
        { translate: `${dx}px ${dy}px`, opacity: reshaped ? RESHAPE_START_OPACITY : 1 },
        { translate: "0px 0px", opacity: 1 },
      ],
      { id: SLIDE_ID, duration: durationMs, easing: SETTLE_EASING },
    );
  }
}

function centerDistance(slot: Slot, x: number, y: number): number {
  return Math.hypot(slot.x + slot.width / 2 - x, slot.y + slot.height / 2 - y);
}

export function nearestSlotIndex(
  slots: readonly Pick<Slot, "x" | "y" | "width" | "height">[],
  x: number,
  y: number,
): number {
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const [index, slot] of slots.entries()) {
    const distance = Math.hypot(slot.x + slot.width / 2 - x, slot.y + slot.height / 2 - y);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  }
  return best;
}

export function createSimpleReorder(options: SimpleReorderOptions) {
  const [dragging, setDragging] = createSignal(false);
  let gesture: Gesture | undefined;
  let suppressClickUntil = 0;
  const cleanups: (() => void)[] = [];

  const scrollTop = () => options.scroller()?.scrollTop ?? 0;

  const update = (current: Gesture) => {
    const dx = current.x - current.startX;
    const dy = current.y - current.startY + scrollTop() - current.scrollStart;
    current.item.style.setProperty("translate", `${dx}px ${dy}px`);
    const sourceIndex = current.slots.findIndex((slot) => slot.element === current.item);
    const source = current.slots[sourceIndex];
    if (!source) return;
    const centerX = source.x + source.width / 2 + dx;
    const centerY = source.y + source.height / 2 + dy;
    const targetIndex = nearestSlotIndex(current.slots, centerX, centerY);
    const target = current.slots[targetIndex];
    const next =
      target &&
      targetIndex !== sourceIndex &&
      centerDistance(target, centerX, centerY) < centerDistance(source, centerX, centerY)
        ? { id: current.id, targetId: target.id, after: targetIndex > sourceIndex }
        : undefined;
    if (current.drop?.targetId === next?.targetId && current.drop?.after === next?.after) return;
    if (next) current.drop = next;
    else delete current.drop;
    const first = next ? Math.min(sourceIndex, targetIndex) : -1;
    const last = next ? Math.max(sourceIndex, targetIndex) : -1;
    const step = next?.after ? -1 : 1;
    for (const [index, slot] of current.slots.entries()) {
      if (slot.element === current.item) continue;
      const neighbor = current.slots[index + step];
      if (!next || index < first || index > last || !neighbor) {
        slot.element.style.removeProperty("translate");
        continue;
      }
      slot.element.style.setProperty("translate", `${neighbor.x - slot.x}px ${neighbor.y - slot.y}px`);
    }
  };

  const activate = (current: Gesture) => {
    if (current.active || gesture !== current) return;
    window.clearTimeout(current.timer);
    current.active = true;
    if (current.list.isConnected) current.list.setPointerCapture?.(current.pointerId);
    const top = scrollTop();
    current.slots = itemsOf(current.list)
      .filter((element) => !element.hasAttribute(SIMPLE_REORDER_STATIC_ATTRIBUTE))
      .filter((element) => element.offsetHeight > 0 || element === current.item)
      .map((element) => slotOf(element, top));
    for (const slot of current.slots) for (const animation of slot.element.getAnimations?.() ?? []) animation.cancel();
    current.item.setAttribute("data-reorder-moving", "");
    current.list.setAttribute("data-reordering", "");
    setDragging(true);
    let lastFrame = performance.now();
    const tick = (now: number) => {
      if (gesture !== current) return;
      const scroller = options.scroller();
      if (scroller) {
        const { top: edgeTop, bottom: edgeBottom } = scroller.getBoundingClientRect();
        const delta =
          current.y < edgeTop + EDGE_SCROLL_PX
            ? -Math.min(12, (edgeTop + EDGE_SCROLL_PX - current.y) / 4)
            : current.y > edgeBottom - EDGE_SCROLL_PX
              ? Math.min(12, (current.y - edgeBottom + EDGE_SCROLL_PX) / 4)
              : 0;
        if (delta) scroller.scrollTop += delta * Math.min(2, (now - lastFrame) / (1000 / 60));
      }
      update(current);
      lastFrame = now;
      current.frame = requestAnimationFrame(tick);
    };
    current.frame = requestAnimationFrame(tick);
  };

  const settle = (list: HTMLElement, before: Map<string, DOMRect>) => {
    requestAnimationFrame(() => slideReorderItems(list, before));
  };

  const finish = (event: PointerEvent, commit: boolean) => {
    const current = gesture;
    if (!current || current.pointerId !== event.pointerId) return;
    gesture = undefined;
    window.clearTimeout(current.timer);
    if (!current.active) return;
    if (current.frame !== undefined) cancelAnimationFrame(current.frame);
    if (current.list.hasPointerCapture?.(current.pointerId)) current.list.releasePointerCapture(current.pointerId);
    if (commit) {
      current.x = event.clientX;
      current.y = event.clientY;
      update(current);
    }
    const before = new Map(current.slots.map((slot) => [slot.id, slot.element.getBoundingClientRect()] as const));
    current.item.removeAttribute("data-reorder-moving");
    current.list.removeAttribute("data-reordering");
    for (const slot of current.slots) slot.element.style.removeProperty("translate");
    setDragging(false);
    suppressClickUntil = performance.now() + CLICK_SUPPRESS_MS;
    if (commit && current.drop) options.onMove(current.drop);
    settle(current.list, before);
  };

  function onPointerDown(this: HTMLElement, event: PointerEvent) {
    if (options.disabled() || !event.isPrimary || event.button !== 0 || gesture) return;
    if (!(event.target instanceof Element)) return;
    const item = event.target.closest<HTMLElement>(`[${SIMPLE_REORDER_ATTRIBUTE}]`);
    const id = item?.getAttribute(SIMPLE_REORDER_ATTRIBUTE);
    if (!item || !id || item.hasAttribute(SIMPLE_REORDER_STATIC_ATTRIBUTE) || !this.contains(item)) return;
    suppressClickUntil = 0;
    const current: Gesture = {
      list: this,
      item,
      id,
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      scrollStart: scrollTop(),
      slots: [],
      active: false,
    };
    gesture = current;
    if (event.pointerType === "touch") current.timer = window.setTimeout(() => activate(current), TOUCH_HOLD_MS);
  }

  const onPointerMove = (event: PointerEvent) => {
    const current = gesture;
    if (!current || current.pointerId !== event.pointerId) return;
    current.x = event.clientX;
    current.y = event.clientY;
    if (!current.active) {
      const moved = Math.hypot(event.clientX - current.startX, event.clientY - current.startY);
      if (moved < MOUSE_DRAG_DISTANCE_PX) return;
      if (current.pointerType === "touch") {
        finish(event, false);
        return;
      }
      activate(current);
    }
    event.preventDefault();
  };

  const onPointerUp = (event: PointerEvent) => finish(event, true);
  const onPointerCancel = (event: PointerEvent) => finish(event, false);
  const onLostCapture = (event: PointerEvent) => {
    if (event.target === event.currentTarget) finish(event, false);
  };
  const onContextMenu = (event: MouseEvent) => {
    if (!gesture?.active) return;
    event.preventDefault();
    event.stopPropagation();
  };
  const onClick = (event: MouseEvent) => {
    if (event.detail === 0 || performance.now() >= suppressClickUntil) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const bind = (list: HTMLElement) => {
    list.addEventListener("pointerdown", onPointerDown);
    list.addEventListener("pointermove", onPointerMove, true);
    list.addEventListener("pointerup", onPointerUp);
    list.addEventListener("pointercancel", onPointerCancel);
    list.addEventListener("lostpointercapture", onLostCapture);
    list.addEventListener("contextmenu", onContextMenu, true);
    list.addEventListener("click", onClick, true);
    cleanups.push(() => {
      list.removeEventListener("pointerdown", onPointerDown);
      list.removeEventListener("pointermove", onPointerMove, true);
      list.removeEventListener("pointerup", onPointerUp);
      list.removeEventListener("pointercancel", onPointerCancel);
      list.removeEventListener("lostpointercapture", onLostCapture);
      list.removeEventListener("contextmenu", onContextMenu, true);
      list.removeEventListener("click", onClick, true);
    });
  };

  onCleanup(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
    if (gesture?.frame !== undefined) cancelAnimationFrame(gesture.frame);
    if (gesture) window.clearTimeout(gesture.timer);
    gesture = undefined;
  });

  return { bind, dragging };
}
