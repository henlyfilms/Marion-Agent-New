import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keepFocusOutOfHiddenFrame } from "./marion-code-focus";

let stop: (() => void) | undefined;

function setUp() {
  document.body.innerHTML = `
    <main class="app-window"><input id="composer" /></main>
    <section class="marion-code-surface"><iframe title="Marion Code"></iframe></section>
  `;
  const composer = document.querySelector<HTMLInputElement>("#composer");
  const frame = document.querySelector("iframe");
  if (!composer || !frame) throw new Error("The test page is incomplete.");
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue(
    Object.assign([new DOMRect(0, 0, 10, 10)], { item: () => null }),
  );
  frame.tabIndex = 0;
  return { composer, frame };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  stop?.();
  stop = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("keepFocusOutOfHiddenFrame", () => {
  it("gives the focus back to the field that had it", () => {
    const { composer, frame } = setUp();
    stop = keepFocusOutOfHiddenFrame(frame, () => false);
    composer.focus();
    frame.focus();
    vi.runAllTimers();
    expect(composer).toHaveFocus();
  });

  it("leaves no focus in the frame when no field had it", () => {
    const { frame } = setUp();
    stop = keepFocusOutOfHiddenFrame(frame, () => false);
    frame.focus();
    vi.runAllTimers();
    expect(document.body).toHaveFocus();
  });

  it("does not go back to a field that lost the focus earlier", () => {
    const { composer, frame } = setUp();
    stop = keepFocusOutOfHiddenFrame(frame, () => false);
    composer.focus();
    composer.blur();
    vi.runAllTimers();
    frame.focus();
    vi.runAllTimers();
    expect(document.body).toHaveFocus();
  });

  it("lets the frame keep the focus while Marion Code is open", () => {
    const { composer, frame } = setUp();
    stop = keepFocusOutOfHiddenFrame(frame, () => true);
    composer.focus();
    frame.focus();
    vi.runAllTimers();
    expect(frame).toHaveFocus();
  });
});
