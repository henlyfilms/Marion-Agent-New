import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createChatRowRest } from "./chat-row-rest";

interface SeenRow {
  row: Element | undefined;
  near: boolean;
  height: number;
}

let report: (seen: readonly SeenRow[]) => void;

class FakeIntersections {
  constructor(
    callback: (entries: { target: Element; isIntersecting: boolean; boundingClientRect: DOMRect }[]) => void,
  ) {
    report = (seen) =>
      callback(
        seen.flatMap(({ row, near, height }) =>
          row ? [{ target: row, isIntersecting: near, boundingClientRect: new DOMRect(0, 0, 600, height) }] : [],
        ),
      );
  }
  observe() {}
  unobserve() {}
  disconnect() {}
}

class FakeSizes {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let dispose = () => {};

function setUp(count: number, enabled = () => true) {
  const scroller = document.createElement("div");
  document.body.append(scroller);
  const rest = createRoot((end) => {
    dispose = end;
    return createChatRowRest({ scrollElement: () => scroller, enabled });
  });
  const rows = Array.from({ length: count }, () => document.createElement("div"));
  for (const row of rows) rest.watch(row);
  scroller.append(...rows);
  return { rest, rows };
}

const resting = (rows: readonly Element[]) => rows.map((row) => row.hasAttribute("data-resting"));

describe("resting chat rows", () => {
  beforeEach(() => {
    vi.stubGlobal("IntersectionObserver", FakeIntersections);
    vi.stubGlobal("ResizeObserver", FakeSizes);
  });

  afterEach(() => {
    dispose();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("rests every row that is far away, also when all rows were made before they came into the page", () => {
    const { rows } = setUp(4);
    report(rows.map((row) => ({ row, near: false, height: 120 })));
    expect(resting(rows)).toEqual([true, true, true, false]);
  });

  it("keeps the measured height while a row rests and gives it back when the row is near", () => {
    const { rows } = setUp(3);
    const [first] = rows;
    if (!first) throw new Error("no row");
    report([{ row: first, near: false, height: 187.5 }]);
    expect(first.style.getPropertyValue("--chat-row-height")).toBe("187.5px");
    report([{ row: first, near: true, height: 187.5 }]);
    expect(first).not.toHaveAttribute("data-resting");
    expect(first.style.getPropertyValue("--chat-row-height")).toBe("");
  });

  it("does not rest a row without a height or a row of a virtualized chat", () => {
    let enabled = true;
    const { rest, rows } = setUp(3, () => enabled);
    report([{ row: rows[0], near: false, height: 0 }]);
    expect(resting(rows)).toEqual([false, false, false]);
    report([{ row: rows[0], near: false, height: 50 }]);
    expect(resting(rows)).toEqual([true, false, false]);
    enabled = false;
    rest.wakeAll();
    report([{ row: rows[1], near: false, height: 50 }]);
    expect(resting(rows)).toEqual([false, false, false]);
  });
});
