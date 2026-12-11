import { describe, expect, it } from "vite-plus/test";

import { ghosttyConsumedMods, ghosttyKeyForCode, ghosttyUnshiftedCodepoint } from "./keyCodes";

describe("ghosttyKeyForCode", () => {
  it("matches the pinned native key enum after the function keys", () => {
    for (const [code, native] of [
      ["F24", 144],
      ["F25", 145],
      ["Fn", 146],
      ["FnLock", 147],
      ["PrintScreen", 148],
      ["ScrollLock", 149],
      ["Pause", 150],
      ["Paste", 175],
    ] as const) {
      expect(ghosttyKeyForCode(code)).toBe(native);
    }
    expect(ghosttyKeyForCode("NotAKey")).toBe(0);
  });
});

describe("ghosttyConsumedMods", () => {
  const shifted = { altKey: false, ctrlKey: false, key: "@", metaKey: false, shiftKey: true };

  it("only consumes a lone Shift producing a character", () => {
    expect(ghosttyConsumedMods(shifted)).toBe(1);
    expect(ghosttyConsumedMods({ ...shifted, ctrlKey: true })).toBe(0);
    expect(ghosttyConsumedMods({ ...shifted, key: "Tab" })).toBe(0);
    expect(ghosttyConsumedMods({ ...shifted, key: " " })).toBe(1);
    expect(ghosttyConsumedMods({ ...shifted, altKey: true }, "Linux x86_64")).toBe(0);
  });
});

describe("ghosttyUnshiftedCodepoint", () => {
  it("provides the logical base character for Kitty keyboard encoding", () => {
    expect(ghosttyUnshiftedCodepoint({ code: "KeyC", key: "c", shiftKey: false })).toBe(
      "c".codePointAt(0),
    );
    expect(ghosttyUnshiftedCodepoint({ code: "KeyC", key: "C", shiftKey: true })).toBe(
      "c".codePointAt(0),
    );
    expect(ghosttyUnshiftedCodepoint({ code: "Digit1", key: "!", shiftKey: true })).toBe(
      "1".codePointAt(0),
    );
    expect(ghosttyUnshiftedCodepoint({ code: "Slash", key: "?", shiftKey: true })).toBe(
      "/".codePointAt(0),
    );
    expect(ghosttyUnshiftedCodepoint({ code: "Digit1", key: "&", shiftKey: false })).toBe(
      "&".codePointAt(0),
    );
    expect(ghosttyUnshiftedCodepoint({ code: "Enter", key: "Enter", shiftKey: false })).toBe(0);
  });
});
