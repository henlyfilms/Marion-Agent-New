import { observeResize } from "./observeResize";

export function keepTallestHeight(element: HTMLElement): () => void {
  let tallest = 0;
  const grow = () => {
    const height = element.offsetHeight;
    if (height <= tallest) return;
    tallest = height;
    element.style.minHeight = `${height}px`;
  };
  const restart = () => {
    tallest = 0;
    element.style.minHeight = "";
    grow();
  };
  const stopObserving = observeResize(element, grow);
  window.addEventListener("resize", restart);
  return () => {
    stopObserving();
    window.removeEventListener("resize", restart);
  };
}
