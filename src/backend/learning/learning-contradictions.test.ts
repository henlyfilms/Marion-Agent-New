// @vitest-environment node
import { describe, expect, it } from "vitest";
import { CONTRADICTION_TEST_SET } from "./contradiction-test-set";
import { oppositeRules, settingConflict, textsContradict } from "./learning-contradictions";

describe("contradiction rules", () => {
  it("finds the clear cases of the fixed set with no false alarm", () => {
    const found = CONTRADICTION_TEST_SET.map((pair) => ({ ...pair, found: textsContradict(pair.newer, pair.older) }));
    const falseAlarms = found.filter((pair) => pair.found && !pair.conflict);
    const truePositives = found.filter((pair) => pair.found && pair.conflict).length;
    const conflicts = found.filter((pair) => pair.conflict).length;
    expect(falseAlarms).toEqual([]);
    expect(CONTRADICTION_TEST_SET).toHaveLength(52);
    expect(truePositives / conflicts).toBeGreaterThanOrEqual(0.8);
    for (const pair of found) expect(textsContradict(pair.older, pair.newer)).toBe(pair.found);
  });

  it("names opposite rules with shared words as meaning candidates only", () => {
    expect(oppositeRules("Always indent with tabs.", "Never use tabs for indentation.")).toBe(true);
    expect(oppositeRules("Always reply in English.", "Always reply fast.")).toBe(false);
  });

  it("finds a memory that names another model or effort than the agent setting", () => {
    const facts = { model: "gpt-6.2-sol", effort: "medium" };
    expect(settingConflict("Your model is gpt-5.1-mini.", facts)).toBe("model");
    expect(settingConflict("Your model is gpt-6.2-sol.", facts)).toBeNull();
    expect(settingConflict("The default effort is high.", facts)).toBe("effort");
    expect(settingConflict("The default effort is medium.", facts)).toBeNull();
    expect(settingConflict("Use gpt-4o-mini for short summaries.", facts)).toBeNull();
    expect(settingConflict("Your model is great at code.", facts)).toBeNull();
  });
});
