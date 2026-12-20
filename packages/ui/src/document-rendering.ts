import { createSignal } from "solid-js";

export const NO_BLUR_ATTRIBUTE = "data-marion-no-blur";

export const STILL_FACES_ATTRIBUTE = "data-marion-still-faces";

export function readStillFaces(): boolean {
  return typeof document !== "undefined" && document.documentElement.hasAttribute(STILL_FACES_ATTRIBUTE);
}

let stillFaces: (() => boolean) | undefined;

export function documentStillFaces(): boolean {
  if (typeof document === "undefined") return false;
  if (!stillFaces) {
    const [current, setCurrent] = createSignal(readStillFaces());
    new MutationObserver(() => setCurrent(readStillFaces())).observe(document.documentElement, {
      attributeFilter: [STILL_FACES_ATTRIBUTE],
    });
    stillFaces = current;
  }
  return stillFaces();
}
