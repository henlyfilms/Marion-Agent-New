import { createEffect, createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatVirtualizer } from "./createChatVirtualizer";

const ROW_HEIGHT = 300;
const VIEWPORT_HEIGHT = 600;

class RowSizes {
  constructor(
    private readonly callback: (
      entries: { target: Element; borderBoxSize: { blockSize: number; inlineSize: number }[] }[],
    ) => void,
  ) {}
  observe(target: Element) {
    if (target instanceof HTMLElement && target.dataset.index !== undefined)
      queueMicrotask(() => this.callback([{ target, borderBoxSize: [{ blockSize: ROW_HEIGHT, inlineSize: 600 }] }]));
  }
  unobserve() {}
  disconnect() {}
}

let dispose = () => {};

function setUp() {
  const scroller = document.createElement("div");
  Object.defineProperties(scroller, {
    offsetWidth: { value: 600 },
    offsetHeight: { value: VIEWPORT_HEIGHT },
    clientHeight: { value: VIEWPORT_HEIGHT },
  });
  document.body.append(scroller);
  const [chat, setChat] = createSignal({ name: "a", count: 40 });
  const list = createRoot((end) => {
    dispose = end;
    const rows = createChatVirtualizer<HTMLDivElement, HTMLDivElement>({
      count: () => chat().count,
      getScrollElement: () => scroller,
      estimateSize: () => 128,
      getItemKey: (index) => `${chat().name}${index}`,
      keyVersion: () => chat().name,
      scrollMargin: () => 0,
      drawLatestFirst: () => true,
    });
    createEffect(rows.getVirtualItems, (items) => {
      scroller.replaceChildren(
        ...items.map((item) => {
          const row = document.createElement("div");
          row.dataset.index = String(item.index);
          row.getBoundingClientRect = () => new DOMRect(0, 0, 600, ROW_HEIGHT);
          rows.measureElement(row);
          return row;
        }),
      );
    });
    return rows;
  });
  const settle = async (ms: number) => {
    flush();
    await vi.advanceTimersByTimeAsync(ms);
    flush();
  };
  const open = (name: string) => setChat({ name, count: 40 });
  const drawn = () => list.getVirtualItems().map((item) => item.index);
  return { open, drawn, settle };
}

describe("opening a chat", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", RowSizes);
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"],
    });
  });

  afterEach(() => {
    dispose();
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("draws all rows in the end", async () => {
    const { open, drawn, settle } = setUp();
    await settle(3_000);
    open("b");
    await settle(3_000);
    expect(drawn()).toHaveLength(40);
  });

  it("draws only the rows that fill the window when it knows their heights, and the rest after the change", async () => {
    const { open, drawn, settle } = setUp();
    await settle(3_000);
    open("b");
    await settle(3_000);
    open("a");
    await settle(0);
    expect(drawn()).toEqual([37, 38, 39]);
    await settle(3_000);
    expect(drawn()).toHaveLength(40);
  });
});
