const SURFACE_SELECTOR = ".marion-code-surface";

export function focusOutsideSurface(): HTMLElement | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body || active.tagName === "IFRAME") return null;
  return active.closest(SURFACE_SELECTOR) ? null : active;
}

export function canTakeFocus(element: HTMLElement | null): element is HTMLElement {
  return element?.isConnected === true && !element.closest("[inert]") && element.getClientRects().length > 0;
}

export function returnFocusAfterClose(opener: HTMLElement | null): void {
  if (focusOutsideSurface()) return;
  const composer = document.querySelector<HTMLElement>(".app-window [role=textbox][contenteditable=true]");
  const target = [opener, composer].find(canTakeFocus);
  if (target) target.focus({ preventScroll: true });
  else if (document.activeElement instanceof HTMLIFrameElement) document.activeElement.blur();
}

export function keepFocusOutOfHiddenFrame(frame: HTMLIFrameElement, open: () => boolean): () => void {
  let last = focusOutsideSurface();
  const remember = () => {
    last = focusOutsideSurface() ?? last;
  };
  const forget = () =>
    setTimeout(() => {
      if (document.activeElement === document.body) last = null;
    });
  const takeBack = () => {
    if (open() || document.activeElement !== frame) return;
    if (canTakeFocus(last)) last.focus({ preventScroll: true });
    else frame.blur();
  };
  const takeBackAfterChange = () => {
    setTimeout(takeBack);
  };
  document.addEventListener("focusin", remember);
  document.addEventListener("focusout", forget);
  frame.addEventListener("focus", takeBackAfterChange);
  window.addEventListener("blur", takeBackAfterChange);
  takeBackAfterChange();
  return () => {
    document.removeEventListener("focusin", remember);
    document.removeEventListener("focusout", forget);
    frame.removeEventListener("focus", takeBackAfterChange);
    window.removeEventListener("blur", takeBackAfterChange);
  };
}
