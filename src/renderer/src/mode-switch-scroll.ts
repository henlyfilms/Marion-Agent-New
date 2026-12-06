import { createEffect, createMemo, onCleanup } from "solid-js";

interface KeptScroll {
  element: Element;
  top: number;
  left: number;
}

export function keepScrollAcrossModeSwitch(mode: () => boolean): () => boolean {
  const scrolled = new Set<Element>();
  const remember = (event: Event) => {
    if (event.target instanceof Element) scrolled.add(event.target);
  };
  document.addEventListener("scroll", remember, { capture: true, passive: true });
  onCleanup(() => document.removeEventListener("scroll", remember, { capture: true }));
  let kept: KeptScroll[] = [];
  const tracked = createMemo(() => {
    const value = mode();
    kept = [];
    for (const element of scrolled) {
      if (element.isConnected) kept.push({ element, top: element.scrollTop, left: element.scrollLeft });
      else scrolled.delete(element);
    }
    return value;
  });
  const restore = (entries: readonly KeptScroll[]) => {
    for (const entry of entries) {
      if (!entry.element.isConnected) continue;
      entry.element.scrollTop = entry.top;
      entry.element.scrollLeft = entry.left;
    }
  };
  createEffect(
    tracked,
    () => {
      const entries = kept;
      kept = [];
      restore(entries);
      requestAnimationFrame(() => restore(entries));
    },
    { defer: true },
  );
  return tracked;
}
