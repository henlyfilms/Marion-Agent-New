const RESIZE_SETTLE_MS = 180;

let installed = false;

export function installResizeGuard(): () => void {
  if (installed || typeof window === "undefined") return () => {};
  installed = true;
  const root = document.documentElement;
  let settleTimer: number | undefined;
  const settle = () => {
    settleTimer = undefined;
    delete root.dataset.resizing;
  };
  const onResize = () => {
    if (root.dataset.resizing === undefined) root.dataset.resizing = "";
    if (settleTimer !== undefined) window.clearTimeout(settleTimer);
    settleTimer = window.setTimeout(settle, RESIZE_SETTLE_MS);
  };
  window.addEventListener("resize", onResize, { passive: true });
  return () => {
    window.removeEventListener("resize", onResize);
    if (settleTimer !== undefined) window.clearTimeout(settleTimer);
    delete root.dataset.resizing;
    installed = false;
  };
}
