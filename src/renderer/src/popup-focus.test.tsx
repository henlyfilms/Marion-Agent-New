import { Dialog, IconButton, Input, X } from "@marion/ui";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import type { JSX } from "@solidjs/web";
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

describe("dialog with a close button before its content", () => {
  const shown = (content: () => JSX.Element) =>
    render(() => (
      <Dialog.Root open>
        <Dialog.Portal>
          <Dialog.Content>
            <Dialog.Title>New channel</Dialog.Title>
            <IconButton label="Close" variant="ghost">
              <X />
            </IconButton>
            {content()}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    ));

  it("starts in the first text field", async () => {
    shown(() => <Input aria-label="Name" />);
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Name" })).toHaveFocus());
  });

  it("does not skip a choice that comes before the text field", async () => {
    shown(() => (
      <>
        <button type="button">Choose a type</button>
        <Input aria-label="Name" />
      </>
    ));
    await waitFor(() => expect(screen.getByRole("button", { name: "Close" })).toHaveFocus());
  });
});
