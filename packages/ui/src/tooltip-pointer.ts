import { createEffect } from "solid-js";

const openLabels = new Set<symbol>();

export function keepPointerInHost(open: () => boolean): void {
  const label = Symbol();
  createEffect(open, (shown) => {
    if (!shown) return;
    openLabels.add(label);
    document.documentElement.setAttribute("data-label-open", "");
    return () => {
      openLabels.delete(label);
      if (openLabels.size === 0) document.documentElement.removeAttribute("data-label-open");
    };
  });
}

export function hidesAfterPress(trigger: HTMLElement, hide: () => void): () => boolean {
  let pressed = false;
  trigger.addEventListener("click", () => {
    pressed = true;
    hide();
  });
  trigger.addEventListener("pointerenter", () => {
    pressed = false;
  });
  trigger.addEventListener("focusin", (event) => {
    if (event.target instanceof Element && event.target.matches(":focus-visible")) pressed = false;
  });
  return () => pressed;
}
