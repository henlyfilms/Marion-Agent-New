import { Dialog, IconButton, Input, X } from "@marion/ui";
import { createFirstAgentDraft, FirstAgentSetup } from "@marion/ui/features/agents/FirstAgentSetup";
import { MessageSelectionActions } from "@marion/ui/features/conversation/SelectionActions";
import { TaskTeachSheet } from "@marion/ui/features/task-teach/TaskTeachSheet";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import type { JSX } from "@solidjs/web";
import { createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";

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

describe("Escape on the new bot form", () => {
  function shown(covered: boolean) {
    const onCancel = vi.fn();
    render(() => (
      <>
        <div inert={covered}>
          <FirstAgentSetup
            value={createFirstAgentDraft()}
            suggestions={[]}
            mode="additional"
            onChange={() => undefined}
            onSubmit={() => undefined}
            onCancel={onCancel}
          />
        </div>
        <div role="dialog" aria-label="Above">
          <Input aria-label="Field above" />
        </div>
      </>
    ));
    return onCancel;
  }

  it("cancels the form from the form itself, but not during text composition", () => {
    const onCancel = shown(false);
    const form = document.querySelector("form");
    if (!form) throw new Error("The form is missing.");
    fireEvent.keyDown(form, { key: "Escape", isComposing: true });
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.keyDown(form, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("keeps the form when Escape belongs to a dialog above it", () => {
    const onCancel = shown(false);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Field above" }), { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("keeps the form while another page covers it", () => {
    const onCancel = shown(true);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(onCancel).not.toHaveBeenCalled();
  });
});

describe("closing a recorded task that is not saved", () => {
  function shown(saved: { workflowId: string; agentName: string } | null) {
    const onClose = vi.fn();
    render(() => (
      <TaskTeachSheet
        draft={{ agentId: "a", surfaces: ["browser"], steps: [], parameters: [] }}
        agents={[{ id: "a", name: "Nora" }]}
        saved={saved}
        run={{ phase: "idle" }}
        repaired={false}
        onSave={async () => true}
        onRun={async () => undefined}
        onRepair={async () => undefined}
        onClose={onClose}
      />
    ));
    return onClose;
  }

  it("asks first on Escape and closes only after the owner discards it", async () => {
    const onClose = shown(null);
    fireEvent.keyDown(await screen.findByRole("textbox", { name: "Task name" }), { key: "Escape" });
    fireEvent.click(await screen.findByRole("button", { name: "Keep the recording" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard the recording" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes a saved task at once", async () => {
    const onClose = shown({ workflowId: "w", agentName: "Nora" });
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Escape with the text actions open", () => {
  it("closes the text actions and leaves the panel behind them open", async () => {
    const closePanel = vi.fn();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) closePanel();
    };
    document.addEventListener("keydown", onKeyDown);
    render(() => (
      <>
        <p data-selection-message-id="m1">A reply to select</p>
        <MessageSelectionActions contextKey="a" disabled={false} onSend={async () => true} />
      </>
    ));
    const selection = window.getSelection();
    selection?.selectAllChildren(screen.getByText("A reply to select"));
    fireEvent.pointerUp(document.body);
    await screen.findByRole("toolbar");
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("toolbar")).toBeNull());
    expect(closePanel).not.toHaveBeenCalled();
    fireEvent.keyUp(document.body, { key: "Escape" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(closePanel).toHaveBeenCalledTimes(1);
    document.removeEventListener("keydown", onKeyDown);
  });
});
