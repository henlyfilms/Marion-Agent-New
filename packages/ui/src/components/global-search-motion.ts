function offsetWithin(element: HTMLElement, ancestor: HTMLElement): number {
  let top = 0;
  let current: Element | null = element;
  while (current instanceof HTMLElement && current !== ancestor) {
    top += current.offsetTop;
    current = current.offsetParent;
  }
  return top;
}

export function trackResultHighlight(
  results: HTMLElement,
  highlight: HTMLElement,
  onActiveRow: (row: HTMLElement | undefined) => void,
): () => void {
  let shown = false;
  const place = (instant: boolean) => {
    const active = results.querySelector<HTMLElement>(".global-search-result[data-highlighted]") ?? undefined;
    onActiveRow(active);
    const row = active ?? results.querySelector<HTMLElement>(".global-search-result[data-first]");
    highlight.hidden = !row;
    if (!row) {
      shown = false;
      return;
    }
    highlight.toggleAttribute("data-instant", instant || !shown);
    shown = true;
    highlight.style.height = `${row.offsetHeight}px`;
    highlight.style.transform = `translateY(${offsetWithin(row, results)}px)`;
  };
  place(true);
  const observer = new MutationObserver((records) => {
    const changes = records.filter((record) => record.target !== highlight);
    if (changes.length === 0) return;
    place(changes.some((record) => record.attributeName === "data-list"));
  });
  observer.observe(results, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["data-highlighted", "data-first", "data-list", "style"],
  });
  return () => observer.disconnect();
}

export function trackResultsHeight(results: HTMLElement, body: HTMLElement, onResize: () => void): () => void {
  if (typeof ResizeObserver === "undefined") return () => undefined;
  let placed = false;
  const place = () => {
    const style = getComputedStyle(results);
    const padding = Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
    const limit = Number.parseFloat(style.maxHeight);
    const height = Math.min(body.offsetHeight + padding, Number.isNaN(limit) ? Number.POSITIVE_INFINITY : limit);
    results.toggleAttribute("data-instant", !placed);
    results.style.height = `${height}px`;
    placed = true;
    onResize();
  };
  place();
  const observer = new ResizeObserver(place);
  observer.observe(body);
  window.addEventListener("resize", place);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", place);
  };
}
