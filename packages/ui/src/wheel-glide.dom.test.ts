import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isNotchedWheel, scrollRowByWheel } from "./wheel-glide";

let frames: FrameRequestCallback[] = [];
let now = 0;

function row(): HTMLElement {
  const element = document.createElement("div");
  Object.defineProperties(element, {
    scrollWidth: { value: 1_000 },
    clientWidth: { value: 200 },
    scrollLeft: { value: 0, writable: true },
  });
  document.body.append(element);
  return element;
}

function wheel(deltaY: number, wheelDeltaY: number): WheelEvent {
  const event = new WheelEvent("wheel", { deltaY, cancelable: true });
  Object.defineProperty(event, "wheelDeltaY", { value: wheelDeltaY });
  return event;
}

function runFrames(count: number): void {
  for (let index = 0; index < count; index += 1) {
    now += 16;
    for (const frame of frames.splice(0)) frame(now);
  }
}

beforeEach(() => {
  frames = [];
  now = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => {
    frames = [];
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("wheel glide", () => {
  it("knows a wheel notch from a trackpad", () => {
    expect(isNotchedWheel(wheel(40, -120))).toBe(true);
    expect(isNotchedWheel(wheel(80, -240))).toBe(true);
    expect(isNotchedWheel(wheel(7, -21))).toBe(false);
  });

  it("moves a row at once with a trackpad", () => {
    const element = row();
    scrollRowByWheel(element, wheel(7, -21));
    expect(element.scrollLeft).toBe(7);
    expect(frames).toHaveLength(0);
  });

  it("eases a notch in one direction and adds the next notch", () => {
    const element = row();
    scrollRowByWheel(element, wheel(40, -120));
    expect(element.scrollLeft).toBe(0);
    const seen: number[] = [];
    for (let index = 0; index < 4; index += 1) {
      runFrames(1);
      seen.push(element.scrollLeft);
    }
    expect(seen).toEqual([...seen].sort((left, right) => left - right));
    expect(element.scrollLeft).toBeLessThan(40);
    scrollRowByWheel(element, wheel(40, -120));
    runFrames(80);
    expect(element.scrollLeft).toBe(80);
    expect(frames).toHaveLength(0);
  });

  it("stops at the end of the row and on a press", () => {
    const element = row();
    scrollRowByWheel(element, wheel(4_000, -12_000));
    runFrames(120);
    expect(element.scrollLeft).toBe(800);
    scrollRowByWheel(element, wheel(-400, 1_200));
    runFrames(3);
    window.dispatchEvent(new Event("pointerdown"));
    const stopped = element.scrollLeft;
    runFrames(10);
    expect(element.scrollLeft).toBe(stopped);
  });
});
