import type { RecentScreenshotList } from "@marion/contracts/ipc";
import {
  defaultShortcut,
  type FixedShortcut,
  fixedShortcutChords,
  SHORTCUT_COMMANDS,
  type ShortcutChord,
  type ShortcutEnvironment,
  shortcutMatches,
} from "@marion/ui/features/settings/keyboard-shortcuts";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { insideOverlay } from "../window/workspace-shortcuts";
import { createRecentScreenshotsKeyHandler, screenshotsPlatform } from "./recent-screenshots-shortcut";
import { ScreenshotPicker } from "./ScreenshotPicker";
import type { ScreenshotsPort } from "./screenshots-port";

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

function chordEvent(init: KeyboardEventInit = {}): KeyboardEvent {
  return new KeyboardEvent("keydown", {
    key: "s",
    code: "KeyS",
    metaKey: true,
    shiftKey: true,
    bubbles: true,
    cancelable: true,
    ...init,
  });
}

function shellIn(simple: boolean) {
  const root = document.createElement("div");
  root.className = simple ? "app-window app-window-simple" : "app-window";
  root.innerHTML = `
    <aside class="${simple ? "simple-sidebar" : "sidebar"}"><button type="button" class="agent-row">Bob</button></aside>
    <main class="conversation-panel">
      <div class="conversation-scroll" tabindex="0"><p>message</p></div>
      <div class="composer-editor" contenteditable="true"></div>
    </main>`;
  document.body.append(root);
  const find = (selector: string) => {
    const element = root.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`missing ${selector}`);
    return element;
  };
  return {
    root,
    composer: find(".composer-editor"),
    messages: find(".conversation-scroll"),
    sidebarRow: find(".agent-row"),
  };
}

describe("Recent Screenshots shortcut handler", () => {
  const listeners: ((event: KeyboardEvent) => void)[] = [];
  afterEach(() => {
    for (const listener of listeners.splice(0)) window.removeEventListener("keydown", listener, true);
    document.body.replaceChildren();
  });

  function install(options: { covered?: boolean; available?: boolean } = {}) {
    const open = vi.fn(() => options.available !== false);
    const listener = createRecentScreenshotsKeyHandler({
      matches: (event) => shortcutMatches(event, defaultShortcut("recentScreenshots", MAC)),
      covered: () => options.covered === true,
      open,
    });
    window.addEventListener("keydown", listener, true);
    listeners.push(listener);
    return open;
  }

  it.each([
    ["Simple Mode", true],
    ["Advanced Mode", false],
  ])("opens the picker in %s from the composer, the message list, the sidebar and no focus", (_mode, simple) => {
    const open = install();
    const shell = shellIn(simple);
    shell.sidebarRow.addEventListener("keydown", (event) => event.stopPropagation());
    shell.composer.focus();
    for (const target of [shell.composer, shell.messages, shell.sidebarRow, document.body]) {
      const event = chordEvent();
      target.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(open).toHaveBeenCalledTimes(4);
  });

  it("stays out of dialogs, menus, covered pages, key repeats and handled events", () => {
    const open = install();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const input = document.createElement("input");
    dialog.append(input);
    document.body.append(dialog);
    input.dispatchEvent(chordEvent());
    document.body.dispatchEvent(chordEvent({ repeat: true }));
    const handled = chordEvent();
    handled.preventDefault();
    document.body.dispatchEvent(handled);
    expect(open).not.toHaveBeenCalled();

    const coveredOpen = install({ covered: true });
    document.body.dispatchEvent(chordEvent());
    expect(coveredOpen).not.toHaveBeenCalled();
  });

  it("lets the key through when the picker cannot open", () => {
    install({ available: false });
    const event = chordEvent();
    document.body.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it("uses the device platform until the app info arrives", () => {
    expect(screenshotsPlatform(undefined, () => "darwin")).toBe("darwin");
    expect(screenshotsPlatform("linux", () => "darwin")).toBe("linux");
  });
});

describe("Recent Screenshots picker keys", () => {
  const list: RecentScreenshotList = {
    available: true,
    folderName: "Desktop",
    screenshots: ["Shot 1.png", "Shot 2.png", "Shot 3.png"].map((name, index) => ({
      name,
      modifiedAt: 1_800_000_000_000 - index * 60_000,
      size: 1024,
      thumbnailUrl: null,
    })),
  };

  async function openPicker() {
    const onAttach = vi.fn(async (_name: string) => undefined);
    const onOpenChange = vi.fn<(open: boolean) => void>();
    const port: ScreenshotsPort = {
      listRecent: async () => list,
      attach: async () => [],
    };
    render(() => (
      <ScreenshotPicker
        open={true}
        onOpenChange={onOpenChange}
        port={port}
        shortcutLabel="Cmd+Shift+S"
        isShortcut={(event) => shortcutMatches(event, defaultShortcut("recentScreenshots", MAC))}
        onAttach={onAttach}
      />
    ));
    await screen.findByTitle("Shot 3.png");
    const dialog = await screen.findByRole("dialog");
    return { dialog, onAttach, onOpenChange };
  }

  it.each([
    ["1", "Shot 1.png"],
    ["2", "Shot 2.png"],
    ["3", "Shot 3.png"],
  ])("attaches with number key %s", async (key, name) => {
    const { dialog, onAttach } = await openPicker();
    fireEvent.keyDown(dialog, { key });
    await vi.waitFor(() => expect(onAttach).toHaveBeenCalledWith(name));
  });

  it("ignores numbers past the recent list and attaches the newest with Enter", async () => {
    const { dialog, onAttach } = await openPicker();
    fireEvent.keyDown(dialog, { key: "9" });
    expect(onAttach).not.toHaveBeenCalled();
    fireEvent.keyDown(dialog, { key: "Enter" });
    await vi.waitFor(() => expect(onAttach).toHaveBeenCalledWith("Shot 1.png"));
  });

  it("closes with Escape and with the shortcut again", async () => {
    const { dialog, onOpenChange } = await openPicker();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();
    fireEvent.keyDown(dialog, { key: "s", code: "KeyS", metaKey: true, shiftKey: true });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
