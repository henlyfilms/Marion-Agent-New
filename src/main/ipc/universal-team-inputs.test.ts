// @vitest-environment node

import { describe, expect, it } from "vitest";
import { parseUniversalMemoryChange, parseUniversalSkillChange } from "./app-inputs";

describe("universal team inputs from the renderer", () => {
  it.each([
    { action: "add", text: "Henly works in Paris." },
    { action: "update", id: "umem-1", text: "Henly works in Lyon." },
    { action: "update", id: "umem-1", locked: true },
    { action: "delete", id: "umem-1" },
  ])("accepts %j", (change) => {
    expect(parseUniversalMemoryChange(change)).toEqual(change);
  });

  it.each([
    null,
    { action: "add" },
    { action: "add", text: "x".repeat(4_001) },
    { action: "add", text: "a", locked: true },
    { action: "update", id: "umem-1" },
    { action: "update", id: "memory-1", text: "a" },
    { action: "delete", id: "../umem" },
    { action: "replace", id: "umem-1" },
  ])("refuses %j", (change) => {
    expect(() => parseUniversalMemoryChange(change)).toThrow("Universal memory change is invalid.");
  });

  it("checks a universal skill change", () => {
    expect(parseUniversalSkillChange({ skillId: "local-skill-1", universal: true })).toEqual({
      skillId: "local-skill-1",
      universal: true,
    });
    expect(() => parseUniversalSkillChange({ skillId: "", universal: true })).toThrow();
    expect(() => parseUniversalSkillChange({ skillId: "local-skill-1", universal: "yes" })).toThrow();
    expect(() => parseUniversalSkillChange({ skillId: "local-skill-1", universal: true, extra: 1 })).toThrow();
  });
});
