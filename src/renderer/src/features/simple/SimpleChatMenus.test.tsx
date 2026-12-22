import { ContextMenu } from "@marion/ui";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { describe, expect, it, vi } from "vitest";
import { SimpleChannelItem } from "./SimpleChatMenus";

function renderMenu(options: { pinned?: boolean; deletable?: boolean } = {}) {
  const actions = {
    onNewChannel: vi.fn(),
    onTogglePin: vi.fn(),
    onMove: vi.fn(),
    onNewFolder: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
  };
  render(() => (
    <SimpleChannelItem
      channel={{ id: "launch", name: "Launch room" }}
      class="simple-bot-item"
      collapsed={false}
      pinned={options.pinned ?? false}
      deletable={options.deletable ?? true}
      folders={[{ id: "work", label: "Work" }]}
      folderId="work"
      {...actions}
    >
      <ContextMenu.Trigger as="button" type="button">
        Launch room
      </ContextMenu.Trigger>
    </SimpleChannelItem>
  ));
  fireEvent.contextMenu(screen.getByRole("button", { name: "Launch room" }));
  return actions;
}

async function choose(name: string): Promise<void> {
  const item = await screen.findByRole("menuitem", { name });
  fireEvent.pointerDown(item, { button: 0, pointerType: "mouse" });
  fireEvent.pointerUp(item, { button: 0, pointerType: "mouse" });
  fireEvent.click(item);
}

describe("Simple mode channel menu", () => {
  it("has the items of the Advanced channel menu in the same order", async () => {
    renderMenu();
    await screen.findByRole("menu", { name: "Channel actions" });
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "New channel",
      "Pin",
      "Move to",
      "Edit channel",
      "Delete channel",
    ]);
  });

  it.each([
    ["New channel", "onNewChannel"],
    ["Pin", "onTogglePin"],
    ["Edit channel", "onEdit"],
    ["Delete channel", "onDelete"],
  ] as const)("runs %s", async (name, action) => {
    const actions = renderMenu();
    await choose(name);
    await vi.waitFor(() => expect(actions[action]).toHaveBeenCalledTimes(1));
  });

  it("offers to unpin a pinned channel and does not delete a channel that works", async () => {
    const actions = renderMenu({ pinned: true, deletable: false });
    expect(await screen.findByRole("menuitem", { name: "Unpin" })).toBeVisible();
    await choose("Delete channel");
    expect(actions.onDelete).not.toHaveBeenCalled();
  });
});
