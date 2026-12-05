import { render } from "@solidjs/testing-library";
import { For } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SimpleSidebarMove } from "./simple-sidebar-order";
import { createSimpleReorder, nearestSlotIndex } from "./simple-sidebar-reorder";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function placeAt(element: HTMLElement, box: Box): void {
  Object.defineProperty(element, "offsetHeight", { configurable: true, value: box.height });
  element.getBoundingClientRect = () => {
    const translate = (element.style.getPropertyValue("translate") || "0px 0px").split(" ");
    const dx = Number.parseFloat(translate[0] ?? "0") || 0;
    const dy = Number.parseFloat(translate[1] ?? "0") || 0;
    const left = box.left + dx;
    const top = box.top + dy;
    return DOMRect.fromRect({ x: left, y: top, width: box.width, height: box.height });
  };
}

class TestPointerEvent extends MouseEvent {
  readonly pointerId = 1;
  readonly pointerType = "mouse";
  readonly isPrimary = true;
}

function pointer(type: string, x: number, y: number): MouseEvent {
  return new TestPointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
}

function renderList(ids: string[], layout: (index: number) => Box, onMove: (move: SimpleSidebarMove) => void) {
  const view = render(() => {
    const reorder = createSimpleReorder({ disabled: () => false, scroller: () => undefined, onMove });
    return (
      <div ref={(element) => reorder.bind(element)} class="simple-bot-list">
        <For each={ids}>
          {(id, index) => (
            <div data-reorder-id={id} ref={(element) => placeAt(element, layout(index()))} class="simple-bot-item">
              <button
                type="button"
                class="simple-bot-row"
                onClick={() => onMove({ id: "clicked", targetId: id, after: false })}
              >
                {id}
              </button>
            </div>
          )}
        </For>
      </div>
    );
  });
  const row = (id: string) => {
    const element = view.container.querySelector<HTMLElement>(`[data-reorder-id="${id}"] button`);
    if (!element) throw new Error(`missing row ${id}`);
    return element;
  };
  return { view, row };
}

beforeEach(() => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Simple sidebar drag to sort", () => {
  const listRow = (index: number): Box => ({ left: 0, top: index * 62, width: 280, height: 58 });
  const gridTile = (index: number): Box => ({
    left: (index % 3) * 92,
    top: Math.floor(index / 3) * 108,
    width: 88,
    height: 104,
  });

  it("drops an agent row onto a new place in the list", () => {
    const onMove = vi.fn<(move: SimpleSidebarMove) => void>();
    const { row } = renderList(["a", "b", "c", "d"], listRow, onMove);
    row("a").dispatchEvent(pointer("pointerdown", 20, 29));
    row("a").dispatchEvent(pointer("pointermove", 20, 60));
    row("a").dispatchEvent(pointer("pointermove", 20, 160));
    row("a").dispatchEvent(pointer("pointerup", 20, 160));
    expect(onMove).toHaveBeenCalledWith({ id: "a", targetId: "c", after: true });
  });

  it("drops a starred agent onto another tile in the 3-column grid", () => {
    const onMove = vi.fn<(move: SimpleSidebarMove) => void>();
    const { row } = renderList(["x", "y", "z", "w"], gridTile, onMove);
    row("w").dispatchEvent(pointer("pointerdown", 44, 160));
    row("w").dispatchEvent(pointer("pointermove", 100, 120));
    row("w").dispatchEvent(pointer("pointerup", 136, 52));
    expect(onMove).toHaveBeenCalledWith({ id: "w", targetId: "y", after: false });
  });

  it("treats a short press as a click and a drag as no click", () => {
    const onMove = vi.fn<(move: SimpleSidebarMove) => void>();
    const { row } = renderList(["a", "b"], listRow, onMove);
    row("a").dispatchEvent(pointer("pointerdown", 20, 29));
    row("a").dispatchEvent(pointer("pointermove", 22, 30));
    row("a").dispatchEvent(pointer("pointerup", 22, 30));
    row("a").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    expect(onMove).toHaveBeenCalledWith({ id: "clicked", targetId: "a", after: false });

    onMove.mockClear();
    row("a").dispatchEvent(pointer("pointerdown", 20, 29));
    row("a").dispatchEvent(pointer("pointermove", 20, 90));
    row("a").dispatchEvent(pointer("pointerup", 20, 90));
    row("a").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith({ id: "a", targetId: "b", after: true });
  });

  it("finds the nearest slot by its centre", () => {
    const slots = [0, 1, 2, 3, 4, 5].map(gridTile).map((box) => ({ ...box, x: box.left, y: box.top }));
    expect(nearestSlotIndex(slots, 230, 160)).toBe(5);
    expect(nearestSlotIndex(slots, 0, 0)).toBe(0);
  });
});
