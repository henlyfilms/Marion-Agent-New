import { PageHeader } from "@marion/ui/features/window/PageHeader";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("reserves Escape for an expanded header popup when focus stays on the heading", async () => {
  const close = vi.fn();
  render(() => (
    <PageHeader frame="window" title="Usage" onBack={close}>
      <button aria-haspopup="dialog" aria-expanded="true" type="button">
        Machine use
      </button>
    </PageHeader>
  ));
  const heading = await screen.findByRole("heading", { name: "Usage" });
  const trigger = screen.getByRole("button", { name: "Machine use" });
  heading.focus();
  expect(fireEvent.keyDown(heading, { key: "Escape" })).toBe(true);
  expect(close).not.toHaveBeenCalled();
  trigger.setAttribute("aria-expanded", "false");
  fireEvent.keyDown(heading, { key: "Escape" });
  expect(close).toHaveBeenCalledTimes(1);
});
