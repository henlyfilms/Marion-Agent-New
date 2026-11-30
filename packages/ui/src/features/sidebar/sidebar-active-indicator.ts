const ACTIVE_ROW = ".agent-row-active:not(.sidebar-first-agent-action)";
const THREAD_SHOWN_ITEM = ".sidebar-agent-item:has(.sidebar-threads[data-open] [aria-current])";
const INDICATED_ATTRIBUTE = "data-sidebar-indicated";
const WATCHED_ATTRIBUTES = ["class", "aria-current", "data-open", "hidden"];

interface RowBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

function sameBox(a: RowBox, b: RowBox): boolean {
  return a.top === b.top && a.left === b.left && a.width === b.width && a.height === b.height;
}

function boxWithin(row: HTMLElement, content: HTMLElement): RowBox | null {
  if (row.offsetWidth === 0 || row.offsetHeight === 0) return null;
  let top = 0;
  let left = 0;
  let node: Element | null = row;
  while (node instanceof HTMLElement && node !== content) {
    top += node.offsetTop;
    left += node.offsetLeft;
    node = node.offsetParent;
    if (node instanceof HTMLElement && node !== content) {
      top += node.clientTop;
      left += node.clientLeft;
    }
  }
  return node === content ? { top, left, width: row.offsetWidth, height: row.offsetHeight } : null;
}

function activeRow(content: HTMLElement): HTMLElement | null {
  for (const row of content.querySelectorAll<HTMLElement>(ACTIVE_ROW)) {
    if (row.closest(THREAD_SHOWN_ITEM)) return null;
    if (row.offsetWidth > 0) return row;
  }
  return null;
}

export function followActiveRow(indicator: HTMLElement, content: HTMLElement): () => void {
  let target: HTMLElement | null = null;
  let shown: RowBox | null = null;

  function place(box: RowBox, glide: boolean): void {
    if (!glide) indicator.setAttribute("data-instant", "");
    indicator.style.transform = `translate3d(${box.left}px, ${box.top}px, 0)`;
    indicator.style.width = `${box.width}px`;
    indicator.style.height = `${box.height}px`;
    indicator.removeAttribute("data-hidden");
    if (glide) return;
    void indicator.offsetWidth;
    indicator.removeAttribute("data-instant");
  }

  function follow(next: HTMLElement | null): void {
    if (next === target) return;
    if (target) {
      target.removeAttribute(INDICATED_ATTRIBUTE);
      resizes.unobserve(target);
    }
    if (next) {
      next.setAttribute(INDICATED_ATTRIBUTE, "");
      resizes.observe(next);
    }
    target = next;
  }

  function measure(): void {
    const next = activeRow(content);
    const box = next ? boxWithin(next, content) : null;
    const moved = next !== target;
    const glide = moved && shown !== null && target?.isConnected === true;
    follow(box ? next : null);
    if (!box) {
      indicator.setAttribute("data-hidden", "");
      shown = null;
      return;
    }
    if (shown && sameBox(shown, box)) return;
    shown = box;
    place(box, glide);
  }

  const resizes = new ResizeObserver(measure);
  const mutations = new MutationObserver(measure);
  resizes.observe(content);
  mutations.observe(content, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: WATCHED_ATTRIBUTES,
  });
  measure();

  return () => {
    mutations.disconnect();
    resizes.disconnect();
    target?.removeAttribute(INDICATED_ATTRIBUTE);
  };
}
