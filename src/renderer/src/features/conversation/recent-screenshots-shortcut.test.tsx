import {
  defaultShortcut,
  type FixedShortcut,
  fixedShortcutChords,
  SHORTCUT_COMMANDS,
  type ShortcutChord,
  type ShortcutEnvironment,
  shortcutMatches,
} from "@marion/ui/features/settings/keyboard-shortcuts";
import { describe, expect, it } from "vitest";
import { insideOverlay } from "../window/workspace-shortcuts";

const MAC: ShortcutEnvironment = { platform: "darwin", browser: false };
const OTHER: ShortcutEnvironment = { platform: "win32", browser: false };
const FIXED: readonly FixedShortcut[] = ["openSettings", "stopAllAgents", "switchServer", "zoom"];

function keyEvent(key: string, modifiers: { meta?: boolean; ctrl?: boolean; shift?: boolean }, target?: Element) {
  return {
    code: `Key${key.toUpperCase()}`,
    key,
    metaKey: modifiers.meta === true,
    ctrlKey: modifiers.ctrl === true,
    shiftKey: modifiers.shift === true,
    altKey: false,
    target: target ?? null,
  };
}

const sameChord = (left: ShortcutChord, right: ShortcutChord) =>
  left.code === right.code &&
  left.meta === right.meta &&
  left.ctrl === right.ctrl &&
  left.shift === right.shift &&
  left.alt === right.alt;

/** Builds the Simple Mode and Advanced Mode window roots with a focused composer in each. */
function composerIn(simple: boolean): { root: HTMLElement; editor: HTMLElement } {
  const root = document.createElement("div");
  root.className = simple ? "app-window app-window-simple" : "app-window";
  const editor = document.createElement("div");
  editor.contentEditable = "true";
  editor.className = "composer-editor";
  root.append(editor);
  document.body.append(root);
  editor.focus();
  return { root, editor };
}

describe("Recent Screenshots shortcut", () => {
  const screenshots = defaultShortcut("recentScreenshots", MAC);

  it("is Cmd+Shift+S on macOS and Ctrl+Shift+S elsewhere", () => {
    expect(screenshots).toEqual({ code: "KeyS", meta: true, ctrl: false, shift: true, alt: false });
    expect(defaultShortcut("recentScreenshots", OTHER)).toEqual({
      code: "KeyS",
      meta: false,
      ctrl: true,
      shift: true,
      alt: false,
    });
  });

  it.each([
    ["Simple Mode", true],
    ["Advanced Mode", false],
  ])("matches from the focused composer in %s and is not treated as an overlay", (_mode, simple) => {
    const { root, editor } = composerIn(simple);
    for (const key of ["s", "S"]) {
      expect(shortcutMatches(keyEvent(key, { meta: true, shift: true }, editor), screenshots)).toBe(true);
    }
    expect(insideOverlay(editor)).toBe(false);
    root.remove();
  });

  it("does not match nearby chords or keys typed during IME composition", () => {
    expect(shortcutMatches(keyEvent("s", { meta: true }), screenshots)).toBe(false);
    expect(shortcutMatches(keyEvent("s", { ctrl: true, shift: true }), screenshots)).toBe(false);
    expect(shortcutMatches({ ...keyEvent("s", { meta: true, shift: true }), isComposing: true }, screenshots)).toBe(
      false,
    );
  });

  it.each([
    ["macOS", MAC],
    ["other platforms", OTHER],
  ])("no other default or fixed shortcut on %s uses the same chord", (_name, environment) => {
    const own = defaultShortcut("recentScreenshots", environment);
    const others = [
      ...SHORTCUT_COMMANDS.filter((command) => command !== "recentScreenshots").map((command) =>
        defaultShortcut(command, environment),
      ),
      ...FIXED.flatMap((fixed) => fixedShortcutChords(fixed, environment)),
    ];
    expect(others.some((chord) => sameChord(chord, own))).toBe(false);
  });

  it("is blocked only inside dialogs and menus", () => {
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    const item = document.createElement("button");
    menu.append(item);
    document.body.append(menu);
    expect(insideOverlay(item)).toBe(true);
    menu.remove();
  });
});
