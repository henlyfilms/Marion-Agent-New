const FROZEN_PROPERTIES = [
  "display",
  "grid-template-rows",
  "grid-template-columns",
  "grid-row",
  "grid-column",
  "margin-inline-start",
  "margin-inline-end",
  "padding-inline-start",
  "padding-inline-end",
  "pointer-events",
] as const;
const FROZEN_DEPTH = 3;

function freezeTree(source: Element, copy: Element, depth: number): void {
  if (!(source instanceof HTMLElement) || !(copy instanceof HTMLElement)) return;
  const computed = getComputedStyle(source);
  for (const property of FROZEN_PROPERTIES) copy.style.setProperty(property, computed.getPropertyValue(property));
  if (depth >= FROZEN_DEPTH) return;
  const sources = source.children;
  const copies = copy.children;
  for (let index = 0; index < sources.length && index < copies.length; index++) {
    const child = sources[index];
    const twin = copies[index];
    if (child && twin) freezeTree(child, twin, depth + 1);
  }
}

export function freezePageExitLayout(ghost: HTMLElement, element: HTMLElement, host: HTMLElement): void {
  const box = element.getBoundingClientRect();
  const frame = host.getBoundingClientRect();
  freezeTree(element, ghost, 0);
  ghost.style.setProperty("position", "absolute");
  ghost.style.setProperty("inset", "auto");
  ghost.style.setProperty("margin", "0");
  ghost.style.setProperty("top", `${box.top - frame.top - host.clientTop}px`);
  ghost.style.setProperty("left", `${box.left - frame.left - host.clientLeft}px`);
  ghost.style.setProperty("width", `${box.width}px`);
  ghost.style.setProperty("height", `${box.height}px`);
  ghost.style.setProperty("pointer-events", "none");
}
