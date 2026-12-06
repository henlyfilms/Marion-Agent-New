import type { ListRecentScreenshotsInput, RecentScreenshot, RecentScreenshotList } from "@marion/contracts/ipc";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { ScreenshotPicker } from "./ScreenshotPicker";
import { trappedTabIndex } from "./screenshot-picker-keys";
import type { ScreenshotsPort } from "./screenshots-port";

const SHOTS: RecentScreenshot[] = Array.from({ length: 8 }, (_, index) => ({
  name: `Screenshot ${index + 1}.png`,
  modifiedAt: Date.UTC(2026, 10, 20, 9, index),
  size: 1024,
  thumbnailUrl: null,
}));

function fakePort(): ScreenshotsPort {
  return {
    listRecent: async (input: ListRecentScreenshotsInput): Promise<RecentScreenshotList> => ({
      available: true,
      folderName: "Desktop",
      screenshots: SHOTS.slice(0, input.limit),
    }),
    attach: async () => [],
  };
}

const isShortcut = (event: KeyboardEvent) => event.metaKey && event.shiftKey && event.code === "KeyS";

function renderPicker() {
  const [open, setOpen] = createSignal(true);
  const onOpenChange = vi.fn((next: boolean) => setOpen(next));
  const onAttach = vi.fn(async (_name: string) => {});
  render(() => (
    <ScreenshotPicker
      open={open()}
      onOpenChange={onOpenChange}
      port={fakePort()}
      shortcutLabel="⌘⇧S"
      isShortcut={isShortcut}
      onAttach={onAttach}
    />
  ));
  return { open, onOpenChange, onAttach };
}

async function openHistoryThenBack() {
  const history = await screen.findByRole("button", { name: "History" });
  fireEvent.click(history);
  const back = await screen.findByRole("button", { name: "Back to recent screenshots" });
  expect(back).toHaveFocus();
  await screen.findByRole("button", { name: `Attach ${SHOTS[7]?.name}` });
  fireEvent.click(back);
  const historyAgain = await screen.findByRole("button", { name: "History" });
  expect(historyAgain).toHaveFocus();
  return historyAgain;
}

describe("trappedTabIndex", () => {
  it("wraps forward and backward and enters from outside the list", () => {
    expect(trappedTabIndex(3, 2, false)).toBe(0);
    expect(trappedTabIndex(3, 0, true)).toBe(2);
    expect(trappedTabIndex(3, 1, false)).toBe(2);
    expect(trappedTabIndex(3, 1, true)).toBe(0);
    expect(trappedTabIndex(3, -1, false)).toBe(0);
    expect(trappedTabIndex(3, -1, true)).toBe(2);
    expect(trappedTabIndex(0, -1, false)).toBeNull();
  });
});

describe("ScreenshotPicker focus", () => {
  it("moves focus to the Back button in History and to the History button after Back", async () => {
    renderPicker();
    await openHistoryThenBack();
  });

  it("keeps Tab and Shift+Tab inside the dialog after History and back", async () => {
    renderPicker();
    const history = await openHistoryThenBack();
    const buttons = within(screen.getByRole("dialog")).getAllByRole("button");
    let current = buttons.indexOf(history);
    expect(current).toBeGreaterThanOrEqual(0);
    const moves = [false, false, false, true, false, false, false, false, true, true, true, true, true, true];
    for (const backwards of moves) {
      const from = buttons[current];
      if (!from) throw new Error("Missing focused button.");
      fireEvent.keyDown(from, { key: "Tab", code: "Tab", shiftKey: backwards });
      current = (current + (backwards ? buttons.length - 1 : 1)) % buttons.length;
      expect(buttons[current]).toHaveFocus();
    }
  });

  it("closes on the shortcut after History and back", async () => {
    const picker = renderPicker();
    const history = await openHistoryThenBack();
    fireEvent.keyDown(history, { key: "S", code: "KeyS", metaKey: true, shiftKey: true });
    expect(picker.onOpenChange).toHaveBeenCalledWith(false);
    flush();
    expect(picker.open()).toBe(false);
  });

  it("closes on Escape after History and back", async () => {
    const picker = renderPicker();
    const history = await openHistoryThenBack();
    fireEvent.keyDown(history, { key: "Escape", code: "Escape" });
    await vi.waitFor(() => expect(picker.onOpenChange).toHaveBeenCalledWith(false));
  });

  it("still attaches by number in Recent after History and back", async () => {
    const picker = renderPicker();
    const history = await openHistoryThenBack();
    fireEvent.keyDown(history, { key: "1", code: "Digit1" });
    await vi.waitFor(() => expect(picker.onAttach).toHaveBeenCalledWith(SHOTS[0]?.name));
  });

  it("attaches the clicked screenshot from History", async () => {
    const picker = renderPicker();
    fireEvent.click(await screen.findByRole("button", { name: "History" }));
    fireEvent.click(await screen.findByRole("button", { name: `Attach ${SHOTS[6]?.name}` }));
    await vi.waitFor(() => expect(picker.onAttach).toHaveBeenCalledWith(SHOTS[6]?.name));
  });
});
