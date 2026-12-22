import { afterEach, describe, expect, it } from "vitest";
import { createChatRowHold } from "./chat-row-hold";

const VIEW_HEIGHT = 500;

function setUp(heights: number[]) {
  const scroll = document.createElement("div");
  const list = document.createElement("div");
  list.className = "virtual-chat-list-static";
  scroll.append(list);
  document.body.append(scroll);
  let position = 0;
  const total = () => heights.reduce((sum, height) => sum + height, 0);
  const furthest = () => Math.max(0, total() - VIEW_HEIGHT);
  const clamp = () => {
    position = Math.min(Math.max(0, position), furthest());
    return position;
  };
  Object.defineProperties(scroll, {
    scrollTop: {
      get: clamp,
      set: (next: number) => {
        position = next;
        clamp();
      },
    },
    scrollHeight: { get: total },
    clientHeight: { get: () => VIEW_HEIGHT },
  });
  scroll.getBoundingClientRect = () => new DOMRect(0, 0, 600, VIEW_HEIGHT);
  heights.forEach((_, index) => {
    const row = document.createElement("div");
    row.getBoundingClientRect = () =>
      new DOMRect(0, heights.slice(0, index).reduce((sum, height) => sum + height, 0) - clamp(), 600, heights[index]);
    list.append(row);
  });
  const lastTop = () => list.lastElementChild?.getBoundingClientRect().top;
  return { scroll, list, heights, lastTop };
}

describe("held chat row", () => {
  afterEach(() => document.body.replaceChildren());

  it("keeps the last row in place when a row above it grows", () => {
    const { scroll, list, heights, lastTop } = setUp([400, 400, 200]);
    const hold = createChatRowHold();
    scroll.scrollTop = 500;
    hold.remember(scroll, list, true);
    const before = lastTop();
    heights[0] = 480;
    hold.restore(scroll);
    expect(lastTop()).toBe(before);
    expect(scroll.scrollTop).toBe(580);
  });

  it("does not undo a scroll of the reader", () => {
    const { scroll, list, lastTop } = setUp([400, 400, 200]);
    const hold = createChatRowHold();
    scroll.scrollTop = 500;
    hold.remember(scroll, list, true);
    scroll.scrollTop = 300;
    hold.restore(scroll);
    expect(scroll.scrollTop).toBe(300);
    expect(lastTop()).toBe(500);
  });

  it("corrects only the growth when the reader scrolls in the same frame", () => {
    const { scroll, list, heights } = setUp([400, 400, 200]);
    const hold = createChatRowHold();
    scroll.scrollTop = 500;
    hold.remember(scroll, list, true);
    scroll.scrollTop = 300;
    heights[0] = 450;
    hold.restore(scroll);
    expect(scroll.scrollTop).toBe(350);
  });

  it("does not correct twice when a shrinking row makes the browser clamp the scroll position", () => {
    const { scroll, list, heights, lastTop } = setUp([400, 400, 200]);
    const hold = createChatRowHold();
    scroll.scrollTop = 500;
    hold.remember(scroll, list, true);
    const before = lastTop();
    heights[0] = 300;
    hold.restore(scroll);
    expect(scroll.scrollTop).toBe(400);
    expect(lastTop()).toBe(before);
  });
});
