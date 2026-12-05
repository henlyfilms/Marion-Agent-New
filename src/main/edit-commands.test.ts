import type { EditCommand } from "@marion/contracts/ipc";
import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import { type EditCommandContents, editMenuTemplate, runEditCommand } from "./edit-commands";

function contents(destroyed = false) {
  return {
    isDestroyed: () => destroyed,
    undo: vi.fn<() => void>(),
    redo: vi.fn<() => void>(),
  } satisfies EditCommandContents;
}

function route(focused: ReturnType<typeof contents> | null, appRenderer: ReturnType<typeof contents> | null) {
  const sent: Array<{ target: string; command: EditCommand }> = [];
  return {
    sent,
    dependencies: {
      focusedContents: () => focused,
      appRendererOf: (candidate: ReturnType<typeof contents>) => (candidate === appRenderer ? "main-window" : null),
      sendToAppRenderer: (target: string, command: EditCommand) => sent.push({ target, command }),
    },
  };
}

describe("runEditCommand", () => {
  it("sends a menu click in the app window to its renderer and does no native edit", () => {
    const app = contents();
    const { sent, dependencies } = route(app, app);
    expect(runEditCommand("undo", false, dependencies)).toBe("renderer");
    expect(sent).toEqual([{ target: "main-window", command: "undo" }]);
    expect(app.undo).not.toHaveBeenCalled();
  });

  it("runs a native edit once for a shortcut the renderer did not handle", () => {
    const app = contents();
    const { sent, dependencies } = route(app, app);
    expect(runEditCommand("redo", true, dependencies)).toBe("native");
    expect(app.redo).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });

  it("never sends an app command to a browser tab or other page", () => {
    const app = contents();
    const tab = contents();
    const { sent, dependencies } = route(tab, app);
    expect(runEditCommand("undo", false, dependencies)).toBe("native");
    expect(tab.undo).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([]);
  });

  it("does nothing without live focused contents", () => {
    expect(runEditCommand("undo", false, route(null, null).dependencies)).toBe("none");
    const gone = contents(true);
    expect(runEditCommand("undo", false, route(gone, gone).dependencies)).toBe("none");
    expect(gone.undo).not.toHaveBeenCalled();
  });
});

function commandItems(menu: MenuItemConstructorOptions): MenuItemConstructorOptions[] {
  const submenu = menu.submenu;
  if (!Array.isArray(submenu)) throw new Error("expected an edit submenu");
  return submenu.filter((item) => typeof item.click === "function");
}

describe("editMenuTemplate", () => {
  const translate = (key: string) => key;

  it("uses Cmd+Z and Cmd+Shift+Z on macOS", () => {
    const items = commandItems(editMenuTemplate(translate, "darwin", () => {}));
    expect(items.map((item) => [item.label, item.accelerator, item.visible])).toEqual([
      ["menu.undo", "CommandOrControl+Z", true],
      ["menu.redo", "Shift+CommandOrControl+Z", true],
    ]);
  });

  it("uses Ctrl+Z, Ctrl+Y and a hidden Ctrl+Shift+Z on Windows (simulated on Linux)", () => {
    const items = commandItems(editMenuTemplate(translate, "win32", () => {}));
    expect(items.map((item) => [item.label, item.accelerator, item.visible])).toEqual([
      ["menu.undo", "CommandOrControl+Z", true],
      ["menu.redo", "Control+Y", true],
      ["menu.redo", "Control+Shift+Z", false],
    ]);
  });

  it("reports whether a click came from a shortcut", () => {
    const run = vi.fn();
    const [undo, redo] = commandItems(editMenuTemplate(translate, "darwin", run));
    const click = (item: MenuItemConstructorOptions | undefined, triggeredByAccelerator: boolean) =>
      item?.click?.(Object.create(null), undefined, { triggeredByAccelerator });
    click(undo, true);
    click(redo, false);
    expect(run.mock.calls).toEqual([
      ["undo", true],
      ["redo", false],
    ]);
  });
});
