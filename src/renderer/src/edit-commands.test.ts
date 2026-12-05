import type { EditCommand } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import {
  type EditShortcutKey,
  type EditSurface,
  editShortcutCommand,
  registerEditSurface,
  registeredEditSurfaces,
  routeEditCommand,
} from "./edit-commands";

const none = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };

function key(input: Partial<EditShortcutKey> & { key: string }): EditShortcutKey {
  return { ...none, ...input };
}

describe("editShortcutCommand on macOS", () => {
  it("maps Cmd+Z to undo and Cmd+Shift+Z to redo", () => {
    expect(editShortcutCommand(key({ key: "z", metaKey: true }), "mac")).toBe("undo");
    expect(editShortcutCommand(key({ key: "Z", metaKey: true, shiftKey: true }), "mac")).toBe("redo");
  });

  it("leaves Ctrl+Z, Ctrl+Y and Cmd+Y to the system", () => {
    expect(editShortcutCommand(key({ key: "z", ctrlKey: true }), "mac")).toBeNull();
    expect(editShortcutCommand(key({ key: "y", ctrlKey: true }), "mac")).toBeNull();
    expect(editShortcutCommand(key({ key: "y", metaKey: true }), "mac")).toBeNull();
  });

  it("reads the physical key on other keyboard layouts", () => {
    expect(editShortcutCommand(key({ key: "я", code: "KeyZ", metaKey: true }), "mac")).toBe("undo");
  });

  it("never acts during IME composition or with Option", () => {
    expect(editShortcutCommand(key({ key: "z", metaKey: true, isComposing: true }), "mac")).toBeNull();
    expect(editShortcutCommand(key({ key: "z", metaKey: true, altKey: true }), "mac")).toBeNull();
  });
});

describe("editShortcutCommand on Windows and Linux (simulated on Linux)", () => {
  it("maps Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y", () => {
    expect(editShortcutCommand(key({ key: "z", ctrlKey: true }), "other")).toBe("undo");
    expect(editShortcutCommand(key({ key: "Z", ctrlKey: true, shiftKey: true }), "other")).toBe("redo");
    expect(editShortcutCommand(key({ key: "y", ctrlKey: true }), "other")).toBe("redo");
  });

  it("ignores Ctrl+Shift+Y, Meta+Z and plain keys", () => {
    expect(editShortcutCommand(key({ key: "Y", ctrlKey: true, shiftKey: true }), "other")).toBeNull();
    expect(editShortcutCommand(key({ key: "z", metaKey: true }), "other")).toBeNull();
    expect(editShortcutCommand(key({ key: "z" }), "other")).toBeNull();
  });
});

function surface(owner: string, history: { undo: string[]; redo: string[] }): EditSurface {
  return {
    owns: (element) => element?.id === owner,
    run: (command) => history[command].shift() ?? null,
  };
}

function element(id: string): Element {
  return Object.assign(Object.create(null), { id });
}

function router(active: Element | null, surfaces: EditSurface[], editable = false) {
  const native: EditCommand[] = [];
  const notices: string[] = [];
  return {
    native,
    notices,
    dependencies: {
      surfaces: () => surfaces,
      activeElement: () => active,
      isEditable: () => editable,
      nativeEdit: (command: EditCommand) => native.push(command),
      notify: (message: string) => notices.push(message),
    },
  };
}

describe("routeEditCommand", () => {
  it("runs one app action and one notice for the focused surface", () => {
    const composer = surface("composer-a", { undo: ["Undid stopping dictation."], redo: [] });
    const { native, notices, dependencies } = router(element("composer-a"), [composer], true);
    expect(routeEditCommand("undo", "shortcut", dependencies)).toBe("app");
    expect(notices).toEqual(["Undid stopping dictation."]);
    expect(native).toEqual([]);
  });

  it("leaves a shortcut to native text undo when the surface has no history", () => {
    const composer = surface("composer-a", { undo: [], redo: [] });
    const { native, notices, dependencies } = router(element("composer-a"), [composer], true);
    expect(routeEditCommand("undo", "shortcut", dependencies)).toBe("native");
    expect(native).toEqual([]);
    expect(notices).toEqual([]);
  });

  it("runs native text undo for a menu click in a text field", () => {
    const { native, dependencies } = router(element("search"), [], true);
    expect(routeEditCommand("redo", "menu", dependencies)).toBe("native");
    expect(native).toEqual(["redo"]);
  });

  it("does nothing for a menu click with no history and no text field", () => {
    const { native, notices, dependencies } = router(element("sidebar"), [], false);
    expect(routeEditCommand("undo", "menu", dependencies)).toBe("none");
    expect(native).toEqual([]);
    expect(notices).toEqual([]);
  });

  it("keeps history per surface", () => {
    const chatA = surface("composer-a", { undo: ["A"], redo: [] });
    const chatB = surface("composer-b", { undo: [], redo: [] });
    const { notices, dependencies } = router(element("composer-b"), [chatA, chatB], true);
    expect(routeEditCommand("undo", "shortcut", dependencies)).toBe("native");
    expect(notices).toEqual([]);
  });

  it("registers and removes surfaces", () => {
    const before = registeredEditSurfaces().length;
    const stop = registerEditSurface(surface("x", { undo: [], redo: [] }));
    expect(registeredEditSurfaces().length).toBe(before + 1);
    stop();
    stop();
    expect(registeredEditSurfaces().length).toBe(before);
  });
});
