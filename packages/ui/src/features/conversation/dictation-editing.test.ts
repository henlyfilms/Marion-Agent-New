import { describe, expect, it } from "vitest";
import {
  DICTATION_SCROLL_STICKY_THRESHOLD_PX,
  isDictationEditKey,
  isDictationScrollNearBottom,
  shouldShowDictationOverlay,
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
      expect(
        isDictationScrollNearBottom({
          scrollTop: 150,
          scrollHeight: 400,
          clientHeight: 200,
        }),
      ).toBe(false);
    });

    it("returns true when content does not overflow", () => {
      expect(isDictationScrollNearBottom({ scrollTop: 0, scrollHeight: 120, clientHeight: 200 })).toBe(true);
    });
  });

  describe("isDictationEditKey", () => {
    it("treats Backspace, Delete, and navigation keys as edit keys", () => {
      for (const key of ["Backspace", "Delete", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"]) {
        expect(isDictationEditKey({ key })).toBe(true);
      }
    });

    it("treats printable characters as edit keys", () => {
      expect(isDictationEditKey({ key: "a" })).toBe(true);
      expect(isDictationEditKey({ key: " " })).toBe(true);
    });

    it("treats Cmd/Ctrl cut, paste, undo, select-all as edit keys but ignores unrelated shortcuts", () => {
      expect(isDictationEditKey({ key: "x", metaKey: true })).toBe(true);
      expect(isDictationEditKey({ key: "v", ctrlKey: true })).toBe(true);
      expect(isDictationEditKey({ key: "z", metaKey: true })).toBe(true);
      expect(isDictationEditKey({ key: "a", metaKey: true })).toBe(true);
      expect(isDictationEditKey({ key: "k", metaKey: true })).toBe(false);
      expect(isDictationEditKey({ key: "Enter" })).toBe(false);
      expect(isDictationEditKey({ key: "Escape" })).toBe(false);
    });
  });

  describe("shouldShowDictationOverlay", () => {
    it("shows overlay only when dictating and user has not started editing", () => {
      expect(shouldShowDictationOverlay({ dictating: false, editingDuringDictation: false })).toBe(false);
      expect(shouldShowDictationOverlay({ dictating: true, editingDuringDictation: false })).toBe(true);
      expect(shouldShowDictationOverlay({ dictating: true, editingDuringDictation: true })).toBe(false);
      expect(shouldShowDictationOverlay({ dictating: false, editingDuringDictation: true })).toBe(false);
    });
  });
});
