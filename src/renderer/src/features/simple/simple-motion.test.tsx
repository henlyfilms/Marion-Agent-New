import { render, screen } from "@solidjs/testing-library";
import { createSignal, flush, Show } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExitGhost, SIMPLE_EXIT_MS } from "./simple-motion";

function setReducedMotion(reduce: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      matches: reduce && query.includes("prefers-reduced-motion"),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }),
  });
}

beforeEach(() => {
  setReducedMotion(false);
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(window, "matchMedia");
});

describe("Simple mode overlay exit", () => {
  function renderOverlay(className: string) {
    const [open, setOpen] = createSignal(true);
    let overlay: HTMLElement | undefined;
    render(() => {
      createExitGhost({ open, element: () => overlay });
      return (
        <div class="simple-shell">
          <Show when={open()}>
            <section ref={(element) => (overlay = element)} class={className} aria-label="Overlay">
              <p>Settings body</p>
            </section>
          </Show>
        </div>
      );
    });
    return { setOpen };
  }

  it("keeps a frozen Settings window on screen while it glides out, then removes it", () => {
    vi.useFakeTimers();
    const { setOpen } = renderOverlay("simple-settings-backdrop");
    setOpen(false);
    flush();
    const ghost = screen.queryByText("Settings body")?.parentElement;
    expect(ghost).toBeDefined();
    expect(ghost?.hasAttribute("data-closing")).toBe(true);
    expect(ghost?.getAttribute("aria-hidden")).toBe("true");
    expect(ghost?.getAttribute("aria-label")).toBe("Overlay");
    vi.advanceTimersByTime(SIMPLE_EXIT_MS);
    expect(screen.queryByText("Settings body")).toBeNull();
  });

  it("drops the leaving copy at once when the overlay opens again", () => {
    vi.useFakeTimers();
    const { setOpen } = renderOverlay("simple-settings-backdrop");
    setOpen(false);
    flush();
    setOpen(true);
    flush();
    const overlays = screen.queryAllByText("Settings body");
    expect(overlays).toHaveLength(1);
    expect(overlays[0]?.parentElement?.hasAttribute("data-closing")).toBe(false);
  });

  it("closes without a leaving copy when the owner asks for reduced motion", () => {
    setReducedMotion(true);
    const { setOpen } = renderOverlay("simple-settings-backdrop");
    setOpen(false);
    flush();
    expect(screen.queryByText("Settings body")).toBeNull();
  });
});
