import { createRoot } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReplyJumpStore } from "./reply-jump-store";

const VIEWPORT = 600;
const ROW = 200;

function setUp(growth: number[]) {
  let rowStart = 2_000;
  let scrollTop = 5_000;
  const scroller = document.createElement("div");
  const row = document.createElement("div");
  row.className = "virtual-chat-row";
  row.dataset.chatSearchMessage = "old";
  scroller.append(row);
  document.body.append(scroller);
  Object.defineProperties(scroller, {
    clientHeight: { value: VIEWPORT },
    scrollHeight: { value: 9_000 },
    scrollTop: { get: () => scrollTop, set: (top: number) => (scrollTop = top) },
  });
  Object.defineProperty(row, "offsetHeight", { value: ROW });
  scroller.getBoundingClientRect = () => new DOMRect(0, 0, 800, VIEWPORT);
  row.getBoundingClientRect = () => new DOMRect(0, rowStart - scrollTop, 800, ROW);
  const scrollTo = vi.fn((options?: ScrollToOptions | number) => {
    if (typeof options !== "object") return;
    scrollTop = options.top ?? scrollTop;
    rowStart += growth.shift() ?? 0;
  });
  Object.defineProperty(scroller, "scrollTo", { value: scrollTo });
  const { store, dispose } = createRoot((end) => ({
    dispose: end,
    store: createReplyJumpStore({
      props: { agent: undefined },
      scrollElement: () => scroller,
      timelineIndexById: () => new Map(),
      scrollToIndex: () => undefined,
      setStickToLatest: () => undefined,
    }),
  }));
  return { store, dispose, scrollTo, rowTop: () => rowStart - scrollTop };
}

describe("jump to the message of a reply", () => {
  afterEach(() => document.body.replaceChildren());

  it("ends with the message in the middle, also when messages above it grow during the scroll", async () => {
    const { store, dispose, rowTop } = setUp([313, 53]);
    await store.reveal("old", undefined, undefined);
    expect(rowTop()).toBe((VIEWPORT - ROW) / 2);
    dispose();
  });

  it("scrolls one time when nothing moves", async () => {
    const { store, dispose, scrollTo, rowTop } = setUp([]);
    await store.reveal("old", undefined, undefined);
    expect(rowTop()).toBe((VIEWPORT - ROW) / 2);
    expect(scrollTo).toHaveBeenCalledTimes(1);
    dispose();
  });
});
