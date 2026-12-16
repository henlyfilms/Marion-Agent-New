import { describe, expect, it } from "vitest";
import { parseLearnFromChatInput, parseLearningSettings, parseUndoLearningInput } from "./learning-inputs";

describe("learning inputs", () => {
  it("accepts undo by change or batch, settings and a chat review", () => {
    expect(parseUndoLearningInput({ revisionId: "r1" })).toEqual({ revisionId: "r1" });
    expect(parseUndoLearningInput({ batchId: "b1" })).toEqual({ batchId: "b1" });
    expect(parseUndoLearningInput({ instructionSplitAgentId: "a1" })).toEqual({ instructionSplitAgentId: "a1" });
    expect(
      parseLearningSettings({
        enabled: true,
        consolidation: false,
        learnEveryTurn: true,
        agentsOff: ["a", "a"],
      }),
    ).toEqual({
      enabled: true,
      consolidation: false,
      learnEveryTurn: true,
      agentsOff: ["a"],
    });
    expect(parseLearnFromChatInput({ agentId: "pip" })).toEqual({ agentId: "pip" });
  });

  it("refuses extra keys, missing switches and bad settings", () => {
    expect(() => parseUndoLearningInput({ revisionId: "r1", batchId: "b1" })).toThrow();
    expect(() => parseUndoLearningInput({ instructionSplitAgentId: "a1", batchId: "b1" })).toThrow();
    expect(() => parseLearningSettings({ enabled: true, consolidation: "no", agentsOff: [] })).toThrow();
    expect(() => parseLearningSettings({ enabled: true, consolidation: false, agentsOff: [] })).toThrow();
    expect(() => parseLearningSettings({ enabled: true, consolidation: false, agentsOff: [1] })).toThrow();
    expect(() => parseLearnFromChatInput({ agentId: "" })).toThrow();
  });
});
