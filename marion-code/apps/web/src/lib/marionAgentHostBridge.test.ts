import { describe, expect, it } from "vitest";
import { matchesToggleShortcut, type ToggleShortcut } from "./marionAgentHostBridge";

function keyEvent(init: Partial<KeyboardEvent> & { key: string; code: string }): KeyboardEvent {
  return {
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    isComposing: false,
    target: null,
    ...init,
  } as KeyboardEvent;
}

const commandShiftM: ToggleShortcut = {
  code: "KeyM",
  ctrl: false,
  alt: false,
  shift: true,
  meta: true,
};

describe("matchesToggleShortcut", () => {
  it("matches the exact chord", () => {
    expect(
      matchesToggleShortcut(
        keyEvent({ key: "M", code: "KeyM", metaKey: true, shiftKey: true }),
        commandShiftM,
      ),
    ).toBe(true);
  });

  it("ignores other modifiers and other keys", () => {
    expect(
      matchesToggleShortcut(keyEvent({ key: "m", code: "KeyM", metaKey: true }), commandShiftM),
    ).toBe(false);
    expect(
      matchesToggleShortcut(
        keyEvent({ key: "M", code: "KeyM", metaKey: true, shiftKey: true, altKey: true }),
        commandShiftM,
      ),
    ).toBe(false);
    expect(
      matchesToggleShortcut(
        keyEvent({ key: "K", code: "KeyK", metaKey: true, shiftKey: true }),
        commandShiftM,
      ),
    ).toBe(false);
  });

  it("follows a rebound chord", () => {
    const rebound: ToggleShortcut = {
      code: "KeyJ",
      ctrl: true,
      alt: true,
      shift: false,
      meta: false,
    };
    expect(
      matchesToggleShortcut(
        keyEvent({ key: "j", code: "KeyJ", ctrlKey: true, altKey: true }),
        rebound,
      ),
    ).toBe(true);
    expect(
      matchesToggleShortcut(
        keyEvent({ key: "M", code: "KeyM", metaKey: true, shiftKey: true }),
        rebound,
      ),
    ).toBe(false);
  });

  it("uses the typed letter on other keyboard layouts", () => {
    expect(
      matchesToggleShortcut(
        keyEvent({ key: "M", code: "Semicolon", metaKey: true, shiftKey: true }),
        commandShiftM,
      ),
    ).toBe(true);
  });
});
