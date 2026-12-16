import { createEffect, createSignal, onCleanup, onSettled, untrack } from "solid-js";
import { computedShift } from "./spring-motion";
import { prefersReducedMotion } from "./utils";

const ENTER_MS = 200;
const EXIT_MS = 140;
const FLOW_MS = 280;
const ENTER_EASING = "cubic-bezier(0.2, 0, 0, 1)";
const EXIT_EASING = "cubic-bezier(0.4, 0, 1, 1)";
const FLOW_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const MIN_FLOW_PX = 0.5;

type Stage = () => HTMLElement | undefined;

interface ScrollPosition {
  index: number;
  left: number;
  top: number;
}

interface ContentSnapshot {
  ghost: HTMLElement;
  scroll: ScrollPosition[];
}

function snapshot(stage: HTMLElement, previousGhost: HTMLElement | undefined): ContentSnapshot {
  const ghost = document.createElement("div");
  ghost.className = "content-swap-ghost";
  ghost.setAttribute("aria-hidden", "true");
  ghost.inert = true;
  const sources: Element[] = [];
  for (const child of stage.children) {
    if (child === previousGhost) continue;
    const copy = child.cloneNode(true);
    if (copy instanceof HTMLElement || copy instanceof SVGElement) copy.style.opacity = getComputedStyle(child).opacity;
    ghost.append(copy);
    sources.push(child, ...child.querySelectorAll("*"));
  }
  const scroll = sources.flatMap((source, index) =>
    source.scrollLeft !== 0 || source.scrollTop !== 0
      ? [{ index, left: source.scrollLeft, top: source.scrollTop }]
      : [],
  );
  return { ghost, scroll };
}

export function createContentSwap(view: () => string, stage: Stage): void {
  let shown: string | undefined;
  let active: { ghost: HTMLElement; timer: number } | undefined;

  const clear = () => {
    if (!active) return;
    window.clearTimeout(active.timer);
    active.ghost.remove();
    active = undefined;
  };

  createEffect(
    () => {
      const next = view();
      const element = untrack(stage);
      const changed = shown !== undefined && shown !== next;
      shown = next;
      return changed && element?.isConnected && !prefersReducedMotion() ? snapshot(element, active?.ghost) : null;
    },
    (before) => {
      const element = stage();
      if (!before || !element) return;
      clear();
      for (const child of element.children)
        child.animate([{ opacity: 0 }, { opacity: 1 }], { duration: ENTER_MS, easing: ENTER_EASING });
      const { ghost, scroll } = before;
      element.append(ghost);
      const copies = ghost.querySelectorAll("*");
      for (const position of scroll) {
        const copy = copies[position.index];
        if (!copy) continue;
        copy.scrollLeft = position.left;
        copy.scrollTop = position.top;
      }
      ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: EXIT_MS, easing: EXIT_EASING, fill: "forwards" });
      active = { ghost, timer: window.setTimeout(clear, EXIT_MS) };
    },
  );
  onCleanup(clear);
}

export function createContentFlow(container: Stage): void {
  onSettled(() => {
    const root = container();
    if (!root) return;
    let width = root.clientWidth;
    let tops = new Map<Element, number>();

    const flow = () => {
      const resized = root.clientWidth !== width;
      const still = resized || prefersReducedMotion();
      width = root.clientWidth;
      const next = new Map<Element, number>();
      for (const child of root.children) {
        if (!(child instanceof HTMLElement)) continue;
        const top = child.offsetTop;
        const previous = tops.get(child);
        next.set(child, top);
        if (still || previous === undefined) continue;
        const shift = previous - top;
        if (Math.abs(shift) < MIN_FLOW_PX) continue;
        const from = shift + computedShift(getComputedStyle(child).transform);
        child.animate([{ transform: `translateY(${from}px)` }, { transform: "none" }], {
          duration: FLOW_MS,
          easing: FLOW_EASING,
        });
      }
      tops = next;
    };

    const sizes = new ResizeObserver(flow);
    const observeChildren = () => {
      sizes.disconnect();
      sizes.observe(root);
      for (const child of root.children) sizes.observe(child);
    };
    const children = new MutationObserver(observeChildren);
    children.observe(root, { childList: true });
    observeChildren();
    return () => {
      sizes.disconnect();
      children.disconnect();
    };
  });
}

export function createMountSteps(last: number): (step: number) => boolean {
  const [current, setCurrent] = createSignal(0);
  onSettled(() => {
    let step = 0;
    let frame = requestAnimationFrame(advance);
    function advance() {
      step += 1;
      setCurrent(step);
      if (step < last) frame = requestAnimationFrame(advance);
    }
    return () => cancelAnimationFrame(frame);
  });
  return (step) => current() >= step;
}
