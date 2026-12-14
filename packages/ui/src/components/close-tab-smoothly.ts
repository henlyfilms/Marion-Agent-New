import { flush } from "solid-js";

const GHOST_EXIT_MS = 160;
const SHIFT_MS = 240;
const EASE_EXIT = "cubic-bezier(0.4, 0, 1, 1)";
const EASE_IOS = "cubic-bezier(0.32, 0.72, 0, 1)";

function reducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function tabElements(list: HTMLElement): HTMLElement[] {
  return [...list.querySelectorAll<HTMLElement>(":scope > [data-value]")];
}

export function closeTabSmoothly(list: HTMLElement | undefined, value: string, close: () => void): void {
  if (!list || reducedMotion() || typeof Element.prototype.animate !== "function") {
    flush(close);
    return;
  }
  const closing = tabElements(list).find((tab) => tab.dataset.value === value);
  const before = new Map(tabElements(list).map((tab) => [tab, tab.getBoundingClientRect().left]));
  let ghost: HTMLElement | null = null;
  if (closing) {
    const listBox = list.getBoundingClientRect();
    const box = closing.getBoundingClientRect();
    const clone = closing.cloneNode(true);
    if (!(clone instanceof HTMLElement)) {
      flush(close);
      return;
    }
    ghost = clone;
    for (const name of [...ghost.classList])
      if (name.endsWith("-tab") && name !== "side-panel-tab") ghost.classList.remove(name);
    for (const name of Object.keys(ghost.dataset)) delete ghost.dataset[name];
    ghost.setAttribute("aria-hidden", "true");
    ghost.inert = true;
    Object.assign(ghost.style, {
      position: "absolute",
      top: `${box.top - listBox.top + list.scrollTop}px`,
      left: `${box.left - listBox.left + list.scrollLeft}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
      margin: "0",
      pointerEvents: "none",
      transition: "none",
    });
  }
  flush(close);
  if (ghost) {
    list.prepend(ghost);
    const exit = ghost.animate(
      [
        { opacity: 1, transform: "translateY(0)" },
        { opacity: 0, transform: "translateY(-2px)" },
      ],
      { duration: GHOST_EXIT_MS, easing: EASE_EXIT, fill: "forwards" },
    );
    const remove = () => ghost?.remove();
    exit.addEventListener("finish", remove, { once: true });
    exit.addEventListener("cancel", remove, { once: true });
  }
  for (const [tab, left] of before) {
    if (tab === closing || !tab.isConnected) continue;
    const offset = left - tab.getBoundingClientRect().left;
    if (Math.abs(offset) < 0.5) continue;
    tab.animate([{ transform: `translateX(${offset}px)` }, { transform: "translateX(0)" }], {
      duration: SHIFT_MS,
      easing: EASE_IOS,
    });
  }
}
