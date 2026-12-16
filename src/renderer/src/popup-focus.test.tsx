import { Dialog } from "@marion/ui";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { describe, expect, it } from "vitest";

describe("dialog opened by its owner", () => {
  it("gives the focus back to the button that opened it", async () => {
    render(() => {
      const [open, setOpen] = createSignal(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Show notes
          </button>
          <Dialog.Root open={open()}>
            <Dialog.Portal>
              <Dialog.Content>
                <Dialog.Title>Notes</Dialog.Title>
                <button type="button" onClick={() => setOpen(false)}>
                  Done
                </button>
              </Dialog.Content>
            </Dialog.Portal>
          </Dialog.Root>
        </>
      );
    });
    const opener = screen.getByRole("button", { name: "Show notes" });
    opener.focus();
    fireEvent.click(opener);
    const done = await screen.findByRole("button", { name: "Done" });
    done.focus();
    fireEvent.click(done);
    await waitFor(() => expect(opener).toHaveFocus());
  });
});
