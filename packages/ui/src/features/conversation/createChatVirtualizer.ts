import {
  defaultRangeExtractor,
  elementScroll,
  measureElement as measureRowElement,
  observeElementOffset,
  observeElementRect,
  type Range,
  type VirtualItem,
  Virtualizer,
} from "@tanstack/virtual-core";
import { createEffect, createMemo, createSignal, createStore, flush, onCleanup, onSettled, untrack } from "solid-js";
import { moveRowBack } from "./chat-row-hold";
import { createChatRowRest } from "./chat-row-rest";

interface ChatVirtualizerOptions<TScrollElement extends Element, TItemElement extends Element> {
  count: () => number;
  getScrollElement: () => TScrollElement | null;
  estimateSize: (index: number) => number;
  getItemKey: (index: number) => string | number;
  keyVersion: () => unknown;
  scrollMargin: () => number;
  keptIndexes?: () => readonly number[];
  stickToLatest?: () => boolean;
  followLatest?: (element: TScrollElement) => void;
  hostHoldsStaticRows?: boolean;
  onChange?: (virtualizer: Virtualizer<TScrollElement, TItemElement>) => void;
  drawLatestFirst?: () => boolean;
  onBeforeRowsDrawn?: (element: TScrollElement) => void;
  onRowsDrawn?: (element: TScrollElement) => void;
}

export interface ChatVirtualizer<TItemElement extends Element> {
  getVirtualItems: () => VirtualItem[];
  getTotalSize: () => number;
  isVirtualized: () => boolean;
  measureElement: (element: TItemElement | null) => void;
  measureRowsNow: () => void;
  scrollMargin: () => number;
  itemStart: (index: number) => number | undefined;
  undrawnSize: () => number;
  scrollToIndex: (index: number, options?: { smooth?: boolean }) => void;
  scrollToOffset: (offset: number) => void;
  firstDrawnIndex: () => number;
  drawAllRows: () => void;
}

const STATIC_CHAT_LIMIT = 100;
const STATIC_CHAT_RETURN = 10;
const LATEST_ROWS_FIRST = 10;
const FEWEST_ROWS_FIRST = 3;
const FIRST_ROWS_VIEWPORTS = 1.25;
const EARLIER_ROWS_PER_FRAME = 5;
const EARLIER_ROWS_BUDGET_MS = 8;
const EARLIER_ROWS_DELAY_MS = 320;
const DRAWN_VIEWPORTS_ABOVE = 3;
export const CHAT_SCROLL_END_THRESHOLD = 80;

export function createChatVirtualizer<TScrollElement extends Element, TItemElement extends Element>(
  options: ChatVirtualizerOptions<TScrollElement, TItemElement>,
): ChatVirtualizer<TItemElement> {
  const initialCount = untrack(options.count);
  const drawsLatestFirst = (): boolean => untrack(() => options.drawLatestFirst?.() === true);
  const latestRowsStart = (count: number): number => Math.max(0, count - LATEST_ROWS_FIRST);
  const visibleRowsStart = (count: number): number => {
    const earliest = latestRowsStart(count);
    const room = (virtualizer.scrollRect?.height ?? 0) * FIRST_ROWS_VIEWPORTS;
    if (room === 0) return earliest;
    let height = 0;
    for (let index = count - 1; index > earliest; index -= 1) {
      const known = virtualizer.itemSizeCache.get(options.getItemKey(index));
      if (known === undefined) return earliest;
      height += known;
      if (height >= room && count - index >= FEWEST_ROWS_FIRST) return index;
    }
    return earliest;
  };
  let drawFrom = initialCount > STATIC_CHAT_LIMIT || !drawsLatestFirst() ? 0 : latestRowsStart(initialCount);
  let drawFrame: number | undefined;
  let drawTimer: number | undefined;
  let drawIdle: number | undefined;
  let earlierRows = 1;
  const [virtualItems, setVirtualItems] = createSignal<VirtualItem[]>(
    untrack(() =>
      fallbackItems(
        initialCount,
        fallbackStart(initialCount, drawFrom),
        options.estimateSize,
        options.getItemKey,
        options.scrollMargin(),
      ),
    ),
  );
  const [totalSize, setTotalSize] = createSignal(initialCount * options.estimateSize(0));
  const stableItems = new Map<VirtualItem["key"], { item: VirtualItem; update: (next: VirtualItem) => void }>();
  const virtualized = createMemo((previous?: boolean) => {
    const count = options.count();
    return previous ? count > STATIC_CHAT_LIMIT - STATIC_CHAT_RETURN : count > STATIC_CHAT_LIMIT;
  });
  const hostHoldsRows = (): boolean => options.hostHoldsStaticRows === true && !untrack(virtualized);
  const syncScrollEndThreshold = (instance: Virtualizer<TScrollElement, TItemElement>): void => {
    instance.options.scrollEndThreshold =
      hostHoldsRows() || options.stickToLatest?.() === false ? -1 : CHAT_SCROLL_END_THRESHOLD;
  };
  const virtualizer = new Virtualizer<TScrollElement, TItemElement>({
    count: 0,
    getScrollElement: options.getScrollElement,
    estimateSize: options.estimateSize,
    getItemKey: options.getItemKey,
    observeElementRect,
    observeElementOffset,
    measureElement: (element, entry, instance) => {
      syncScrollEndThreshold(instance);
      if (!entry) {
        const index = instance.indexFromElement(element);
        return (
          instance.itemSizeCache.get(instance.options.getItemKey(index)) ??
          instance.measurementsCache[index]?.size ??
          instance.options.estimateSize(index)
        );
      }
      return measureRowElement(element, entry, instance);
    },
    scrollToFn: (offset, scroll, instance) => {
      const element = instance.scrollElement;
      if (element && scroll.adjustments !== undefined && options.stickToLatest?.()) {
        if (options.followLatest) {
          options.followLatest(element);
          return;
        }
        elementScroll(element.scrollHeight - element.clientHeight, { ...scroll, adjustments: 0 }, instance);
        return;
      }
      elementScroll(offset, scroll, instance);
    },
    overscan: 5,
    useAnimationFrameWithResizeObserver: true,
    anchorTo: "end",
    followOnAppend: "auto",
    scrollEndThreshold: CHAT_SCROLL_END_THRESHOLD,
    initialRect: { width: 1, height: 600 },
  });
  let refreshQueued = false;
  const rest = createChatRowRest({
    scrollElement: options.getScrollElement,
    enabled: () => !untrack(virtualized),
  });

  const cancelDrawing = (): void => {
    if (drawFrame !== undefined) cancelAnimationFrame(drawFrame);
    if (drawIdle !== undefined) window.cancelIdleCallback(drawIdle);
    window.clearTimeout(drawTimer);
    drawTimer = undefined;
    drawFrame = undefined;
    drawIdle = undefined;
  };

  let scroller: TScrollElement | null = null;

  const enoughRowsAbove = (): boolean =>
    scroller !== null && scroller.scrollTop > scroller.clientHeight * DRAWN_VIEWPORTS_ABOVE;

  const continueDrawing = (): void => {
    if (drawFrom === 0 || drawFrame !== undefined || drawTimer !== undefined) return;
    if (enoughRowsAbove() && typeof window.requestIdleCallback === "function") {
      earlierRows = 1;
      drawIdle ??= window.requestIdleCallback(drawEarlierRows);
      return;
    }
    if (drawIdle !== undefined) window.cancelIdleCallback(drawIdle);
    drawIdle = undefined;
    drawFrame = requestAnimationFrame(drawEarlierRows);
  };

  const listenToScroller = (next: TScrollElement | null): void => {
    if (scroller === next) return;
    scroller?.removeEventListener("scroll", continueDrawing);
    scroller = next;
    scroller?.addEventListener("scroll", continueDrawing, { passive: true });
  };

  const stopDrawingEarlierRows = (): void => {
    cancelDrawing();
    drawFrom = 0;
  };

  let prependedAnchor: { row: TItemElement; top: number } | undefined;
  const unmeasuredRows = new Set<TItemElement>();
  let measureQueued = false;

  const measureNewRows = (measureAll = false): void => {
    measureQueued = false;
    const anchor = prependedAnchor;
    prependedAnchor = undefined;
    for (const element of unmeasuredRows) {
      if (!element.isConnected) continue;
      virtualizer.measureElement(element);
      const index = virtualizer.indexFromElement(element);
      if (!measureAll && !anchor && index !== virtualizer.options.count - 1) continue;
      const height = Math.round(element.getBoundingClientRect().height);
      if (height > 0) virtualizer.resizeItem(index, height);
    }
    unmeasuredRows.clear();
    const scroll = virtualizer.scrollElement;
    if (scroll && anchor?.row.isConnected) {
      scroll.scrollTop += anchor.row.getBoundingClientRect().top - anchor.top;
      untrack(() => options.onRowsDrawn?.(scroll));
    }
  };

  const measureRowsNow = (): void => {
    for (const element of virtualizer.elementsCache.values()) {
      if (!element.isConnected) continue;
      const height = Math.round(element.getBoundingClientRect().height);
      if (height > 0) virtualizer.resizeItem(virtualizer.indexFromElement(element), height);
    }
    flush();
  };

  const latestDrawnRow = (): HTMLElement | undefined => {
    let latest: HTMLElement | undefined;
    let latestIndex = -1;
    for (const row of virtualizer.elementsCache.values()) {
      if (!(row instanceof HTMLElement) || !row.isConnected) continue;
      const index = virtualizer.indexFromElement(row);
      if (index <= latestIndex) continue;
      latest = row;
      latestIndex = index;
    }
    return latest;
  };

  const drawRowsFrom = (index: number): void => {
    const element = options.getScrollElement();
    if (element) untrack(() => options.onBeforeRowsDrawn?.(element));
    const held = element ? latestDrawnRow() : undefined;
    const heldTop = held?.getBoundingClientRect().top;
    drawFrom = index;
    flush(refresh);
    measureNewRows(true);
    if (element) {
      if (held && heldTop !== undefined) moveRowBack(element, held, held.getBoundingClientRect().top - heldTop);
      untrack(() => options.onRowsDrawn?.(element));
    }
    untrack(() => options.onChange?.(virtualizer));
  };

  const drawEarlierRows = (): void => {
    drawFrame = undefined;
    drawIdle = undefined;
    if (drawFrom === 0) return;
    const started = performance.now();
    drawRowsFrom(Math.max(0, drawFrom - earlierRows));
    const rowsInBudget = (earlierRows * EARLIER_ROWS_BUDGET_MS) / Math.max(1, performance.now() - started);
    earlierRows = Math.max(1, Math.min(EARLIER_ROWS_PER_FRAME, earlierRows + 1, Math.floor(rowsInBudget)));
    continueDrawing();
  };

  const drawAllRows = (then?: () => void): void => {
    if (drawFrom === 0) {
      then?.();
      return;
    }
    cancelDrawing();
    drawFrame = requestAnimationFrame(() => {
      drawFrame = undefined;
      if (drawFrom > 0) drawRowsFrom(0);
      then?.();
    });
  };

  const opensOtherRows = (count: number): boolean => {
    if (!drawsLatestFirst() || count <= LATEST_ROWS_FIRST || untrack(virtualized)) return false;
    const checkedRows = drawFrom > 0 ? count : count - LATEST_ROWS_FIRST;
    return !Array.from({ length: checkedRows }, (_, index) => options.getItemKey(index)).some((key) =>
      stableItems.has(key),
    );
  };

  const drawLatestRowsFirst = (count: number): void => {
    stopDrawingEarlierRows();
    drawFrom = visibleRowsStart(count);
    earlierRows = 1;
    listenToScroller(options.getScrollElement());
    drawTimer = window.setTimeout(() => {
      drawTimer = undefined;
      continueDrawing();
    }, EARLIER_ROWS_DELAY_MS);
  };

  const refresh = (): void => {
    const measured = [...virtualizer.getVirtualItems()];
    const count = options.count();
    const isVirtualized = untrack(virtualized);
    if (isVirtualized) {
      stopDrawingEarlierRows();
      rest.wakeAll();
    }
    drawFrom = Math.min(drawFrom, Math.max(0, count - FEWEST_ROWS_FIRST));
    const items =
      !isVirtualized || measured.length === 0
        ? fallbackItems(
            count,
            fallbackStart(count, isVirtualized ? 0 : drawFrom),
            options.estimateSize,
            options.getItemKey,
            options.scrollMargin(),
          )
        : measured;
    const activeKeys = new Set(items.map((item) => item.key));
    const nextItems = items.map((item) => {
      const existing = stableItems.get(item.key);
      if (existing) {
        if (!virtualItemsEqual(existing.item, item)) existing.update(item);
        return existing.item;
      }
      const [stored, setStored] = createStore(Object.assign({}, item));
      stableItems.set(item.key, { item: stored, update: (next) => setStored(() => next) });
      return stored;
    });
    for (const key of stableItems.keys()) {
      if (!activeKeys.has(key)) stableItems.delete(key);
    }
    setVirtualItems((current) =>
      current.length === nextItems.length && current.every((item, index) => item === nextItems[index])
        ? current
        : nextItems,
    );
    setTotalSize(virtualizer.getTotalSize() || count * options.estimateSize(0));
  };

  const scheduleRefresh = (): void => {
    if (refreshQueued) return;
    refreshQueued = true;
    queueMicrotask(() => {
      refreshQueued = false;
      refresh();
    });
  };

  let keptRows: SelectedRows | undefined;
  let keptKeys: readonly [VirtualItem["key"], VirtualItem["key"]] | undefined;
  let keptPageIndexes: readonly number[] = [];

  const drawnIndexes = (range: Range): number[] =>
    withKeptIndexes(
      keptRows ? withSelectedRows(range, keptRows) : defaultRangeExtractor(range),
      keptPageIndexes,
      range.count,
    );

  const keepRows = (rows: SelectedRows | undefined): void => {
    if (rows?.[0] === keptRows?.[0] && rows?.[1] === keptRows?.[1]) return;
    keptRows = rows;
    keptKeys = rows && [options.getItemKey(rows[0]), options.getItemKey(rows[1])];
    virtualizer.setOptions({
      ...virtualizer.options,
      rangeExtractor: (range) => drawnIndexes(range),
    });
    scheduleRefresh();
  };

  const selectedRows = (): SelectedRows | undefined => {
    const selection = document.getSelection();
    if (!untrack(virtualized) || !selection?.rangeCount) return undefined;
    const range = selection.getRangeAt(0);
    let first = Number.POSITIVE_INFINITY;
    let last = -1;
    for (const element of virtualizer.elementsCache.values()) {
      if (!element.isConnected || !range.intersectsNode(element)) continue;
      const index = virtualizer.indexFromElement(element);
      first = Math.min(first, index);
      last = Math.max(last, index);
    }
    return last < 0 ? undefined : [first, last];
  };

  const rowsWithKeys = (keys: readonly [VirtualItem["key"], VirtualItem["key"]], count: number) => {
    let first = -1;
    let last = -1;
    for (let index = 0; index < count; index += 1) {
      const key = options.getItemKey(index);
      if (key === keys[0]) first = index;
      if (key === keys[1]) last = index;
    }
    return first < 0 || last < first ? undefined : ([first, last] as const);
  };

  const rememberPrependedRow = (count: number): void => {
    const added = count - virtualizer.options.count;
    if (added <= 0 || added >= count || virtualized() || drawFrom !== 0 || options.stickToLatest?.() !== false) return;
    const first = virtualItems()[0];
    if (first?.index !== 0 || first.key !== options.getItemKey(added)) return;
    const row = virtualizer.elementsCache.get(first.key);
    if (row?.isConnected) prependedAnchor = { row, top: row.getBoundingClientRect().top };
  };

  let drawnRowsVersion: unknown;

  createEffect(
    () => {
      const count = options.count();
      return {
        count,
        keyVersion: options.keyVersion(),
        scrollMargin: options.scrollMargin(),
        kept: options.keptIndexes?.() ?? [],
      };
    },
    ({ count, keyVersion, scrollMargin, kept }) => {
      untrack(() => {
        keptPageIndexes = kept;
        const rowsVersion = `${count}:${String(keyVersion)}`;
        if (rowsVersion !== drawnRowsVersion && opensOtherRows(count)) drawLatestRowsFirst(count);
        drawnRowsVersion = rowsVersion;
        if (keptKeys) keepRows(rowsWithKeys(keptKeys, count));
        rememberPrependedRow(count);
        syncScrollEndThreshold(virtualizer);
        virtualizer.shouldAdjustScrollPositionOnItemSizeChange = hostHoldsRows() ? () => false : undefined;
        virtualizer.setOptions({
          ...virtualizer.options,
          useAnimationFrameWithResizeObserver: !hostHoldsRows(),
          followOnAppend: options.followLatest || options.stickToLatest?.() === false ? false : "auto",
          count,
          getScrollElement: options.getScrollElement,
          estimateSize: options.estimateSize,
          getItemKey: options.getItemKey,
          scrollMargin,
          rangeExtractor: (range) => drawnIndexes(range),
          onChange: (instance) => {
            scheduleRefresh();
            untrack(() => options.onChange?.(instance));
          },
        });
        virtualizer._willUpdate();
      });
      scheduleRefresh();
    },
  );

  onCleanup(() => {
    stopDrawingEarlierRows();
    listenToScroller(null);
  });

  onSettled(() => {
    const cleanup = virtualizer._didMount();
    virtualizer._willUpdate();
    scheduleRefresh();
    const keepSelectedRows = () => keepRows(selectedRows());
    document.addEventListener("selectionchange", keepSelectedRows);
    return () => {
      document.removeEventListener("selectionchange", keepSelectedRows);
      cleanup();
    };
  });

  return {
    getVirtualItems: () => {
      return virtualItems();
    },
    getTotalSize: totalSize,
    isVirtualized: virtualized,
    measureElement: (element) => {
      if (!element) {
        virtualizer.measureElement(null);
        return;
      }
      unmeasuredRows.add(element);
      if (element instanceof HTMLElement) rest.watch(element);
      if (measureQueued) return;
      measureQueued = true;
      queueMicrotask(measureNewRows);
    },
    measureRowsNow,
    scrollMargin: options.scrollMargin,
    itemStart: (index) => virtualizer.measurementsCache[index]?.start,
    undrawnSize: () => {
      const first = virtualized() ? undefined : virtualItems()[0]?.index;
      const firstStart = virtualizer.measurementsCache[0]?.start;
      const drawnStart = first === undefined ? undefined : virtualizer.measurementsCache[first]?.start;
      return firstStart === undefined || drawnStart === undefined ? 0 : drawnStart - firstStart;
    },
    scrollToIndex: (index, scroll) =>
      drawAllRows(() =>
        virtualizer.scrollToIndex(index, { align: "start", behavior: scroll?.smooth ? "smooth" : "auto" }),
      ),
    scrollToOffset: (offset) => virtualizer.scrollToOffset(offset, { align: "start", behavior: "auto" }),
    firstDrawnIndex: () => drawFrom,
    drawAllRows: () => drawAllRows(),
  };
}

const HISTORY_BOUNDARY_ROWS = 5;
const HISTORY_BOUNDARY_DISTANCE = 80;

export function chatHistoryBoundaryReached(
  scrollElement: HTMLElement | undefined,
  firstRenderedIndex: number,
  followsLatest = false,
): boolean {
  if (!scrollElement) return false;
  const readerTop = followsLatest ? scrollElement.scrollHeight - scrollElement.clientHeight : scrollElement.scrollTop;
  return readerTop <= HISTORY_BOUNDARY_DISTANCE && firstRenderedIndex <= HISTORY_BOUNDARY_ROWS;
}

export function calculateChatScrollMargin(
  scrollElement: HTMLElement | undefined,
  virtualRoot: HTMLElement | undefined,
): number {
  if (!scrollElement || !virtualRoot) return 0;
  return Math.max(
    0,
    virtualRoot.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top + scrollElement.scrollTop,
  );
}

function withKeptIndexes(drawn: number[], kept: readonly number[], count: number): number[] {
  const added = kept.filter((index) => index >= 0 && index < count && !drawn.includes(index));
  return added.length === 0 ? drawn : [...drawn, ...added].sort((left, right) => left - right);
}

function virtualItemsEqual(left: VirtualItem, right: VirtualItem): boolean {
  return (
    left.key === right.key &&
    left.index === right.index &&
    left.start === right.start &&
    left.end === right.end &&
    left.size === right.size &&
    left.lane === right.lane
  );
}

type SelectedRows = readonly [first: number, last: number];

function withSelectedRows(range: Range, [first, last]: SelectedRows): number[] {
  const indexes = new Set(defaultRangeExtractor(range));
  for (let index = first; index <= Math.min(last, range.count - 1); index += 1) indexes.add(index);
  return [...indexes].sort((left, right) => left - right);
}

function fallbackStart(count: number, drawFrom: number): number {
  return count <= STATIC_CHAT_LIMIT ? drawFrom : Math.max(0, count - STATIC_CHAT_RETURN);
}

function fallbackItems(
  count: number,
  startIndex: number,
  estimateSize: (index: number) => number,
  getItemKey: (index: number) => string | number,
  scrollMargin: number,
): VirtualItem[] {
  return Array.from({ length: count - startIndex }, (_, offset): VirtualItem => {
    const index = startIndex + offset;
    const size = estimateSize(index);
    const start = scrollMargin + index * size;
    return { key: getItemKey(index), index, start, end: start + size, size, lane: 0 };
  });
}
