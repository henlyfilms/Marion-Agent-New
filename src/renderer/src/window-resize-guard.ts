const RESIZE_SETTLE_MS = 160;
const RESIZING_CLASS = "window-resizing";

export function installWindowResizeGuard(root: HTMLElement): () => void {
  let settle: ReturnType<typeof setTimeout> | undefined;
  const onResize = () => {
    if (!root.classList.contains(RESIZING_CLASS)) root.classList.add(RESIZING_CLASS);
    clearTimeout(settle);
    settle = setTimeout(() => root.classList.remove(RESIZING_CLASS), RESIZE_SETTLE_MS);
  };
  window.addEventListener("resize", onResize, { passive: true });
  return () => {
    window.removeEventListener("resize", onResize);
    clearTimeout(settle);
    root.classList.remove(RESIZING_CLASS);
  };
}
