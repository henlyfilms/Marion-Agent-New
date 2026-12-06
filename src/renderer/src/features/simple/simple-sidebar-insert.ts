import { createEffect, createMemo, onCleanup } from "solid-js";
import { prefersReducedMotion, SIMPLE_IOS_EASING } from "./simple-motion";

const INSERT_MS = 340;
const INSERT_RISE_PX = 4;
const INSERT_TARGETS = "[data-section-id], [data-channel-id]";

function insertKey(element: Element): string {
  const sectionId = element.getAttribute("data-section-id");
  return sectionId === null ? `channel:${element.getAttribute("data-channel-id") ?? ""}` : `section:${sectionId}`;
}

function growIn(element: HTMLElement): void {
  const height = element.getBoundingClientRect().height;
  if (height <= 0) return;
  element.style.overflow = "clip";
  const animation = element.animate(
    [
      { height: "0px", opacity: 0, transform: `translateY(-${INSERT_RISE_PX}px)` },
      { height: `${height}px`, opacity: 1, transform: "none" },
    ],
    { duration: INSERT_MS, easing: SIMPLE_IOS_EASING },
  );
  const settle = () => element.style.removeProperty("overflow");
  animation.addEventListener("finish", settle, { once: true });
  animation.addEventListener("cancel", settle, { once: true });
}

function fadeIn(element: HTMLElement): void {
  element.animate(
    [
      { opacity: 0, transform: `translateY(${INSERT_RISE_PX}px)` },
      { opacity: 1, transform: "none" },
    ],
    { duration: INSERT_MS, easing: SIMPLE_IOS_EASING },
  );
}

export function createSimpleInsertMotion(ready: () => boolean) {
  const seen = new Set<string>();
  const settled = createMemo(ready);
  let root: HTMLElement | undefined;
  let armed = false;

  const scan = (animate: boolean) => {
    if (!root) return;
    const added = [...root.querySelectorAll<HTMLElement>(INSERT_TARGETS)].filter((element) => {
      const key = insertKey(element);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const [element, ...rest] = added;
    if (!element || rest.length > 0 || !animate || prefersReducedMotion()) return;
    if (element.hasAttribute("data-section-id")) fadeIn(element);
    else growIn(element);
  };

  createEffect(settled, (isReady) => {
    armed = false;
    if (!isReady) return;
    const frame = requestAnimationFrame(() => {
      scan(false);
      armed = true;
    });
    return () => cancelAnimationFrame(frame);
  });

  const observer = new MutationObserver(() => scan(armed));
  onCleanup(() => observer.disconnect());

  return {
    bind(element: HTMLElement) {
      root = element;
      observer.disconnect();
      observer.observe(element, { childList: true, subtree: true });
      scan(false);
    },
  };
}
