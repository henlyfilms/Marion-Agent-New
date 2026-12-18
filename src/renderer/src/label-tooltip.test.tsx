import { LabelTooltip, LabelTooltipTrigger, MotionTooltip } from "@marion/ui";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

class TestPointerEvent extends MouseEvent {
  readonly pointerType = "mouse";
}

describe("label tooltip", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function hover(element: HTMLElement) {
    fireEvent(element, new TestPointerEvent("pointerenter", { bubbles: true }));
    vi.advanceTimersByTime(600);
    flush();
  }

  it("stays closed while the popup of its button is open", () => {
    const [expanded, setExpanded] = createSignal(true);
    render(() => (
      <LabelTooltip content="Where the builder runs">
        <LabelTooltipTrigger as="span" aria-label="place">
          <button type="button" aria-haspopup="listbox" aria-expanded={expanded() ? "true" : "false"}>
            Local
          </button>
        </LabelTooltipTrigger>
      </LabelTooltip>
    ));
    const trigger = screen.getByLabelText("place");
    const matches = trigger.matches.bind(trigger);
    vi.spyOn(trigger, "matches").mockImplementation((selector) => selector === ":hover" || matches(selector));
    hover(trigger);
    expect(screen.queryByRole("tooltip")).toBeNull();

    setExpanded(false);
    flush();
    fireEvent(trigger, new TestPointerEvent("pointerleave", { bubbles: true }));
    vi.advanceTimersByTime(600);
    flush();
    hover(trigger);
    expect(screen.queryByRole("tooltip")).not.toBeNull();
  });

  it("stays closed after a press that came before its delay, until the pointer enters again", () => {
    render(() => (
      <>
        <MotionTooltip content="Switch to the agents">
          <button type="button">Rail</button>
        </MotionTooltip>
        <LabelTooltip content="Switch to the code page">
          <LabelTooltipTrigger as="button" type="button">
            Sidebar
          </LabelTooltipTrigger>
        </LabelTooltip>
      </>
    ));
    const rail = screen.getByRole("button", { name: "Rail" });
    const sidebar = screen.getByRole("button", { name: "Sidebar" });
    const matches = sidebar.matches.bind(sidebar);
    vi.spyOn(sidebar, "matches").mockImplementation((selector) => selector === ":hover" || matches(selector));
    for (const trigger of [rail, sidebar]) {
      fireEvent(trigger, new TestPointerEvent("pointerenter", { bubbles: true }));
      vi.advanceTimersByTime(50);
      fireEvent.click(trigger);
      vi.advanceTimersByTime(600);
      flush();
      expect(screen.queryByRole("tooltip")).toBeNull();
      fireEvent(trigger, new TestPointerEvent("pointerleave", { bubbles: true }));
      vi.advanceTimersByTime(600);
      hover(trigger);
      expect(screen.queryByRole("tooltip")).not.toBeNull();
      fireEvent(trigger, new TestPointerEvent("pointerleave", { bubbles: true }));
      vi.advanceTimersByTime(600);
      flush();
    }
  });

  it("keeps the pointer out of embedded pages while a label shows, because they hide the leave from the label", () => {
    render(() => (
      <MotionTooltip content="Switch to the agents">
        <button type="button">Rail</button>
      </MotionTooltip>
    ));
    const rail = screen.getByRole("button", { name: "Rail" });
    hover(rail);
    expect(screen.queryByRole("tooltip")).not.toBeNull();
    expect(document.documentElement.hasAttribute("data-label-open")).toBe(true);
    fireEvent(rail, new TestPointerEvent("pointerleave", { bubbles: true }));
    vi.advanceTimersByTime(600);
    flush();
    expect(document.documentElement.hasAttribute("data-label-open")).toBe(false);
  });

  it("leaves embedded pages free while a label shows for keyboard focus", () => {
    render(() => (
      <MotionTooltip content="Switch to the agents">
        <button type="button">Rail</button>
      </MotionTooltip>
    ));
    const rail = screen.getByRole("button", { name: "Rail" });
    const matches = rail.matches.bind(rail);
    vi.spyOn(rail, "matches").mockImplementation((selector) => selector === ":focus-visible" || matches(selector));
    fireEvent.focusIn(rail);
    vi.advanceTimersByTime(600);
    flush();
    expect(screen.queryByRole("tooltip")).not.toBeNull();
    expect(document.documentElement.hasAttribute("data-label-open")).toBe(false);
  });

  it("frees embedded pages again on a pointer press while a hover label shows", () => {
    render(() => (
      <MotionTooltip content="Switch to the agents">
        <button type="button">Rail</button>
      </MotionTooltip>
    ));
    const rail = screen.getByRole("button", { name: "Rail" });
    hover(rail);
    expect(document.documentElement.hasAttribute("data-label-open")).toBe(true);
    fireEvent(document.body, new TestPointerEvent("pointerdown", { bubbles: true }));
    expect(document.documentElement.hasAttribute("data-label-open")).toBe(false);
  });
});
