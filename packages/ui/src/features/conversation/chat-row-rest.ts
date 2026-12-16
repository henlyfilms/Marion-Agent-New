import { onCleanup } from "solid-js";

const RESTING_ATTRIBUTE = "data-resting";
const ROW_HEIGHT_PROPERTY = "--chat-row-height";
const WAKE_MARGIN = "100% 0px";
const WIDTH_SETTLE_MS = 200;
const ROWS_WOKEN_PER_FRAME = 6;

interface ChatRowRestOptions {
  scrollElement: () => Element | null;
  enabled: () => boolean;
}

interface ChatRowRest {
  watch: (row: HTMLElement) => void;
  wakeAll: () => void;
}

function wakeChatRow(row: HTMLElement): void {
  if (!row.hasAttribute(RESTING_ATTRIBUTE)) return;
  row.removeAttribute(RESTING_ATTRIBUTE);
  row.style.removeProperty(ROW_HEIGHT_PROPERTY);
}

function restChatRow(row: HTMLElement, height: number): void {
  if (row.hasAttribute(RESTING_ATTRIBUTE) || height <= 0) return;
  row.style.setProperty(ROW_HEIGHT_PROPERTY, `${height}px`);
  row.setAttribute(RESTING_ATTRIBUTE, "");
}

export function createChatRowRest(options: ChatRowRestOptions): ChatRowRest {
  const rows = new Set<HTMLElement>();
  let observed: Element | null = null;
  let intersections: IntersectionObserver | undefined;
  let widths: ResizeObserver | undefined;
  let width: number | undefined;
  let settleTimer: number | undefined;
  let wakeFrame: number | undefined;

  const forget = (row: HTMLElement): void => {
    rows.delete(row);
    intersections?.unobserve(row);
  };

  const stopWaking = (): void => {
    window.clearTimeout(settleTimer);
    if (wakeFrame !== undefined) cancelAnimationFrame(wakeFrame);
    wakeFrame = undefined;
  };

  const measureAgain = (): void => {
    const stale = [...rows].filter((row) => row.hasAttribute(RESTING_ATTRIBUTE)).reverse();
    const step = (): void => {
      wakeFrame = undefined;
      for (const row of stale.splice(0, ROWS_WOKEN_PER_FRAME)) {
        wakeChatRow(row);
        intersections?.unobserve(row);
        intersections?.observe(row);
      }
      if (stale.length > 0) wakeFrame = requestAnimationFrame(step);
    };
    step();
  };

  const onIntersections = (entries: IntersectionObserverEntry[]): void => {
    for (const row of rows) if (!row.isConnected) forget(row);
    for (const entry of entries) {
      const row = entry.target;
      if (!(row instanceof HTMLElement) || !row.isConnected) continue;
      if (entry.isIntersecting || !options.enabled() || row.nextElementSibling === null) wakeChatRow(row);
      else restChatRow(row, entry.boundingClientRect.height);
    }
  };

  const disconnect = (): void => {
    stopWaking();
    intersections?.disconnect();
    widths?.disconnect();
    intersections = undefined;
    widths = undefined;
    width = undefined;
  };

  const connect = (): boolean => {
    const scroller = options.scrollElement();
    if (!scroller || typeof IntersectionObserver === "undefined" || typeof ResizeObserver === "undefined") return false;
    if (observed === scroller && intersections) return true;
    disconnect();
    observed = scroller;
    intersections = new IntersectionObserver(onIntersections, { root: scroller, rootMargin: WAKE_MARGIN });
    widths = new ResizeObserver(([entry]) => {
      const next = entry?.contentRect.width;
      if (next === width) return;
      const changed = width !== undefined;
      width = next;
      if (!changed) return;
      stopWaking();
      settleTimer = window.setTimeout(measureAgain, WIDTH_SETTLE_MS);
    });
    widths.observe(scroller);
    for (const row of rows) intersections.observe(row);
    return true;
  };

  onCleanup(() => {
    disconnect();
    rows.clear();
  });

  return {
    watch: (row) => {
      if (!connect()) return;
      rows.add(row);
      intersections?.observe(row);
    },
    wakeAll: () => {
      for (const row of rows) wakeChatRow(row);
    },
  };
}
