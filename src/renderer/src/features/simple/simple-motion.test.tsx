import { render, screen } from "@solidjs/testing-library";
import { createSignal, flush, Show } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExitGhost, createSimpleAgentSwap, SIMPLE_EXIT_MS, SIMPLE_SWAP_MS } from "./simple-motion";

type AnimateCall = { element: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions | number | undefined };

let animateCalls: AnimateCall[] = [];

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
  animateCalls = [];
  setReducedMotion(false);
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value(this: HTMLElement, keyframes: Keyframe[], options?: KeyframeAnimationOptions | number) {
      animateCalls.push({ element: this, keyframes, options });
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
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

  it.each([
    ["Settings modal", "simple-settings-backdrop"],
    ["Tasks, Sessions, Usage and Stats page", "simple-page-view"],
  ])("keeps a frozen %s on screen while it glides out, then removes it", (_name, className) => {
    vi.useFakeTimers();
    const { setOpen } = renderOverlay(className);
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

describe("Simple mode agent switch", () => {
  function renderChat() {
    const [agentId, setAgentId] = createSignal("alpha");
    const [view, setView] = createSignal("agents");
    let root: HTMLDivElement | undefined;
    render(() => {
      createSimpleAgentSwap({ root: () => root, agentId, view, enabled: () => true });
      return (
        <div ref={(element) => (root = element)}>
          <button type="button" class="simple-chat-pill">
            <span class="simple-chat-pill-name">{agentId()}</span>
          </button>
          <div class="simple-main-panes">
            <div class="conversation-scroll">messages</div>
          </div>
        </div>
      );
    });
    return { setAgentId, setView };
  }

  const transcriptSlides = () =>
    animateCalls.filter(
      (call) =>
        call.element.classList.contains("conversation-scroll") &&
        call.keyframes[0]?.transform === "translateY(12px)" &&
        call.keyframes[1]?.transform === "none",
    );

  it("slides the conversation in and morphs the chat pill without remounting", () => {
    const { setAgentId } = renderChat();
    expect(animateCalls).toHaveLength(0);
    setAgentId("beta");
    flush();
    const slides = transcriptSlides();
    expect(slides).toHaveLength(1);
    expect(slides[0]?.options).toMatchObject({ duration: SIMPLE_SWAP_MS, easing: "cubic-bezier(0.32, 0.72, 0, 1)" });
    expect(animateCalls.some((call) => call.element.classList.contains("simple-chat-pill-name"))).toBe(true);
    expect(animateCalls.every((call) => !String(call.keyframes[0]?.transform ?? "").startsWith("scale"))).toBe(true);
  });

  it("crossfades instead of sliding when the view changes", () => {
    const { setView } = renderChat();
    setView("tasks");
    flush();
    expect(transcriptSlides()).toHaveLength(0);
    expect(animateCalls.some((call) => call.element.classList.contains("simple-main-panes"))).toBe(true);
  });

  it("does not animate when the owner asks for reduced motion", () => {
    setReducedMotion(true);
    const { setAgentId } = renderChat();
    setAgentId("beta");
    flush();
    expect(animateCalls).toHaveLength(0);
  });
});
