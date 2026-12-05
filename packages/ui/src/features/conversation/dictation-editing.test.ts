import { describe, expect, it } from "vitest";
import {
  DICTATION_SCROLL_STICKY_THRESHOLD_PX,
  dictationRemainder,
  isDictationEditKey,
  isDictationScrollNearBottom,
  joinDictation,
} from "./dictation-editing";

describe("dictation-editing", () => {
  describe("isDictationScrollNearBottom", () => {
    it("returns true when scrolled all the way to the bottom", () => {
      expect(isDictationScrollNearBottom({ scrollTop: 200, scrollHeight: 400, clientHeight: 200 })).toBe(true);
    });

    it("returns true when within threshold of the bottom", () => {
      expect(
        isDictationScrollNearBottom({
          scrollTop: 200 - DICTATION_SCROLL_STICKY_THRESHOLD_PX,
          scrollHeight: 400,
          clientHeight: 200,
        }),
      ).toBe(true);
    });

    it("returns false when the user scrolled up beyond threshold", () => {
      expect(isDictationScrollNearBottom({ scrollTop: 150, scrollHeight: 400, clientHeight: 200 })).toBe(false);
    });

    it("returns true when content does not overflow", () => {
      expect(isDictationScrollNearBottom({ scrollTop: 0, scrollHeight: 120, clientHeight: 200 })).toBe(true);
    });
  });

  describe("isDictationEditKey", () => {
    it("treats deletion and navigation as edit keys", () => {
      for (const key of ["Backspace", "Delete", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"])
        expect(isDictationEditKey({ key })).toBe(true);
    });

    it("treats printable characters as edit keys", () => {
      expect(isDictationEditKey({ key: "a" })).toBe(true);
      expect(isDictationEditKey({ key: " " })).toBe(true);
    });

    it("keeps undo and redo out of the commit keys so the edit router owns them", () => {
      expect(isDictationEditKey({ key: "z", metaKey: true })).toBe(false);
      expect(isDictationEditKey({ key: "y", ctrlKey: true })).toBe(false);
      expect(isDictationEditKey({ key: "x", metaKey: true })).toBe(true);
      expect(isDictationEditKey({ key: "v", ctrlKey: true })).toBe(true);
      expect(isDictationEditKey({ key: "a", metaKey: true })).toBe(true);
      expect(isDictationEditKey({ key: "k", metaKey: true })).toBe(false);
      expect(isDictationEditKey({ key: "Escape" })).toBe(false);
      expect(isDictationEditKey({ key: "Enter" })).toBe(false);
    });

    it("ignores keys sent during IME composition", () => {
      expect(isDictationEditKey({ key: "a", isComposing: true })).toBe(false);
      expect(isDictationEditKey({ key: "Process" })).toBe(false);
    });
  });

  describe("dictationRemainder", () => {
    it("shows the whole live transcript when nothing is committed", () => {
      expect(dictationRemainder("  hello there  ", "")).toBe("hello there");
    });

    it("shows only words spoken after the committed part", () => {
      expect(dictationRemainder("hello there general kenobi", "hello there")).toBe("general kenobi");
    });

    it("returns nothing for a late event that repeats only committed words", () => {
      expect(dictationRemainder("hello there", "hello there")).toBe("");
      expect(dictationRemainder("hello", "hello there")).toBe("");
    });

    it("ignores punctuation and case changes in a revised transcript", () => {
      expect(dictationRemainder("Hello, there. General Kenobi", "hello there")).toBe("General Kenobi");
    });

    it("realigns when the engine merges committed words", () => {
      expect(dictationRemainder("I will go today and then rest", "I will go to day")).toBe("and then rest");
    });

    it("realigns when the engine splits a committed word", () => {
      expect(dictationRemainder("send it to day after", "send it today")).toBe("after");
    });

    it("falls back to the word count when the tail cannot be found", () => {
      expect(dictationRemainder("alpha beta gamma delta", "one two")).toBe("gamma delta");
    });

    it("never doubles a chunk across repeated commits and the final transcript", () => {
      let committed = "";
      let draft = "Note:";
      const updates = ["buy", "buy milk", "buy milk and", "buy milk and eggs", "buy milk and eggs today"];
      for (const [index, live] of updates.entries()) {
        if (index % 2 === 1) {
          const pending = dictationRemainder(live, committed);
          draft = joinDictation(draft, pending);
          committed = joinDictation(committed, pending);
        }
      }
      draft = joinDictation(draft, dictationRemainder("Buy milk and eggs today.", committed));
      expect(draft).toBe("Note: buy milk and eggs today.");
    });
  });

  describe("joinDictation", () => {
    it("adds a single space only when needed", () => {
      expect(joinDictation("", "hi")).toBe("hi");
      expect(joinDictation("Hello", "world")).toBe("Hello world");
      expect(joinDictation("Hello ", "world")).toBe("Hello world");
      expect(joinDictation("Hello\n", "world")).toBe("Hello\nworld");
      expect(joinDictation("Hello", "   ")).toBe("Hello");
    });
  });
});
