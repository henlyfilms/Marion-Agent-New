import { LabelTooltip, LabelTooltipTrigger } from "@marion/ui";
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
});
