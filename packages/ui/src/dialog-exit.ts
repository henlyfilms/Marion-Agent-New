import { onCleanup } from "solid-js";
import { prefersReducedMotion } from "./utils";

const EXIT_FALLBACK_MS = 400;
const OVERLAY = ".ui-dialog-overlay";
const CONTENT = ".ui-dialog-content";

const ghosted = new WeakSet<Element>();

interface Snapshot {
  scroll: number[];
  values: string[];
}

function snapshot(element: HTMLElement): Snapshot {
  return {
    scroll: Array.from(element.querySelectorAll("*"), (child) => child.scrollTop),
    values: Array.from(element.querySelectorAll("input, textarea"), (field) =>
      field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : "",
    ),
  };
}

function restore(copy: HTMLElement, saved: Snapshot): void {
  for (const [index, child] of Array.from(copy.querySelectorAll("*")).entries()) {
    const top = saved.scroll[index];
    if (top) child.scrollTop = top;
  }
  for (const [index, field] of Array.from(copy.querySelectorAll("input, textarea")).entries()) {
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
      field.value = saved.values[index] ?? "";
  }
}

function markClosed(element: Element): void {
  element.removeAttribute("data-expanded");
  element.setAttribute("data-closed", "");
}

function ghostOf(element: HTMLElement): HTMLElement | null {
  const copy = element.cloneNode(true);
  if (!(copy instanceof HTMLElement)) return null;
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  copy.style.pointerEvents = "none";
  copy.removeAttribute("id");
  for (const child of copy.querySelectorAll("[id]")) child.removeAttribute("id");
  markClosed(copy);
  for (const child of copy.querySelectorAll(`${CONTENT}, ${OVERLAY}`)) markClosed(child);
  return copy;
}

function play(copy: HTMLElement, place: Node | null, saved: Snapshot): void {
  queueMicrotask(() => {
    const host = place?.isConnected ? place : document.body;
    host.appendChild(copy);
    restore(copy, saved);
    const running = copy.getAnimations({ subtree: true });
    if (running.length === 0) {
      copy.remove();
      return;
    }
    const fallback = setTimeout(() => copy.remove(), EXIT_FALLBACK_MS);
    void Promise.allSettled(running.map((animation) => animation.finished)).then(() => {
      clearTimeout(fallback);
      copy.remove();
    });
  });
}

function leaveOverlay(overlay: HTMLElement, place: Node | null, content?: HTMLElement): void {
  if (ghosted.has(overlay)) return;
  ghosted.add(overlay);
  const saved = snapshot(overlay);
  const copy = ghostOf(overlay);
  if (!copy) return;
  if (content && !copy.querySelector(CONTENT)) {
    const inner = ghostOf(content);
    if (inner) copy.append(inner);
  }
  play(copy, place, saved);
}

function leaveContent(content: HTMLElement, place: Node | null): void {
  const saved = snapshot(content);
  const copy = ghostOf(content);
  if (copy) play(copy, place, saved);
}

export function useDialogExit(kind: "overlay" | "content"): (element: HTMLElement) => void {
  let element: HTMLElement | undefined;
  let place: Node | null = null;
  let overlay: HTMLElement | null = null;
  let overlayPlace: Node | null = null;
  onCleanup(() => {
    if (!element || prefersReducedMotion() || typeof element.animate !== "function") return;
    if (kind === "overlay") leaveOverlay(element, place);
    else if (overlay) leaveOverlay(overlay, overlayPlace, element);
    else leaveContent(element, place);
  });
  return (node) => {
    element = node;
    queueMicrotask(() => {
      place = node.parentNode;
      overlay = kind === "content" ? (node.parentElement?.closest<HTMLElement>(OVERLAY) ?? null) : null;
      overlayPlace = overlay?.parentNode ?? null;
    });
  };
}
