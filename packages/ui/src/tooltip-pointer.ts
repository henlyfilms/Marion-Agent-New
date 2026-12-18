import { createEffect, createSignal } from "solid-js";

const openLabels = new Set<symbol>();

function release(label: symbol): void {
  openLabels.delete(label);
  if (openLabels.size === 0) document.documentElement.removeAttribute("data-label-open");
}

export function keepPointerInHost(open: () => boolean): (trigger: HTMLElement) => void {
  const label = Symbol();
  const [hovered, setHovered] = createSignal(false);
  createEffect(
    () => open() && hovered(),
    (shown) => {
      if (!shown) return;
      openLabels.add(label);
      document.documentElement.setAttribute("data-label-open", "");
      const onPointerDown = () => release(label);
      document.addEventListener("pointerdown", onPointerDown, true);
      return () => {
        document.removeEventListener("pointerdown", onPointerDown, true);
        release(label);
      };
    },
  );
  return (trigger) => {
    trigger.addEventListener("pointerenter", (event) => {
      if (event.pointerType !== "touch") setHovered(true);
    });
    trigger.addEventListener("pointerleave", () => setHovered(false));
  };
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
