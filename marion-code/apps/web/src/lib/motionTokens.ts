function cssDurationMs(value: string): number {
  const amount = Number.parseFloat(value) || 0;
  return value.trim().endsWith("ms") ? amount : amount * 1000;
}

type DurationToken = "--mc-dur-popup" | "--mc-dur-exit";
type EaseToken = "--mc-ease-out" | "--mc-ease-exit";

const knownTokens = new Map<string, string>();

export function readMotionToken(name: DurationToken | EaseToken | "--mc-enter-opacity"): string {
  const known = knownTokens.get(name);
  if (known !== undefined) return known;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  if (value !== "") knownTokens.set(name, value);
  return value;
}

export function readMotionTiming(
  durationToken: DurationToken,
  easeToken: EaseToken,
): { readonly duration: number; readonly easing: string } | null {
  if (document.documentElement.hasAttribute("data-resizing")) return null;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return null;
  const duration = cssDurationMs(readMotionToken(durationToken));
  const easing = readMotionToken(easeToken);
  return duration > 1 && easing !== "" ? { duration, easing } : null;
}

export function fadeOutRemovedElement(element: HTMLElement): void {
  if (typeof element.animate !== "function" || !element.isConnected) return;
  const timing = readMotionTiming("--mc-dur-exit", "--mc-ease-exit");
  if (!timing) return;
  const copy = element.cloneNode(true) as HTMLElement;
  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  copy.removeAttribute("role");
  copy.removeAttribute("data-context-menu");
  element.after(copy);
  const scrolled = element.firstElementChild?.scrollTop ?? 0;
  if (copy.firstElementChild) copy.firstElementChild.scrollTop = scrolled;
  const animation = copy.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, fill: "forwards" });
  const remove = () => copy.remove();
  animation.finished.then(remove, remove);
}
