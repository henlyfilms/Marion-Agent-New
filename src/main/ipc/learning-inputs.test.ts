import { describe, expect, it } from "vitest";
import {
  parseDecideLearningInput,
  parseLearnFromChatInput,
  parseLearningSettings,
  parseUndoLearningInput,
} from "./learning-inputs";

describe("learning inputs", () => {
  it("accepts decisions, undo by change or batch, settings and a chat review", () => {
    expect(parseDecideLearningInput({ proposalId: "p1", decision: "reject" })).toEqual({
      proposalId: "p1",
      decision: "reject",
    });
    expect(parseDecideLearningInput({ proposalId: "p1", decision: "approve", text: "Edited." })).toEqual({
      proposalId: "p1",
      decision: "approve",
      text: "Edited.",
    });
    expect(parseUndoLearningInput({ revisionId: "r1" })).toEqual({ revisionId: "r1" });
    expect(parseUndoLearningInput({ batchId: "b1" })).toEqual({ batchId: "b1" });
    expect(parseUndoLearningInput({ instructionSplitAgentId: "a1" })).toEqual({ instructionSplitAgentId: "a1" });
    expect(
      parseLearningSettings({
        enabled: true,
        consolidation: false,
        autoSaveMemories: true,
        learnEveryTurn: true,
        agentsOff: ["a", "a"],
      }),
    ).toEqual({
      enabled: true,
      consolidation: false,
      autoSaveMemories: true,
      learnEveryTurn: true,
      agentsOff: ["a"],
    });
    expect(parseLearnFromChatInput({ agentId: "pip" })).toEqual({ agentId: "pip" });
  });

  it("refuses edited rejections, long text, extra keys and bad settings", () => {
    expect(() => parseDecideLearningInput({ proposalId: "p1", decision: "reject", text: "x" })).toThrow();
    expect(() => parseDecideLearningInput({ proposalId: "p1", decision: "approve", text: "x".repeat(601) })).toThrow();
    expect(() => parseDecideLearningInput({ proposalId: "p1", decision: "apply" })).toThrow();
    expect(() => parseDecideLearningInput({ proposalId: "p1", decision: "approve", force: true })).toThrow();
    expect(() => parseUndoLearningInput({ revisionId: "r1", batchId: "b1" })).toThrow();
    expect(() => parseUndoLearningInput({ instructionSplitAgentId: "a1", batchId: "b1" })).toThrow();
    expect(() => parseLearningSettings({ enabled: true, consolidation: "no", agentsOff: [] })).toThrow();
    expect(() => parseLearningSettings({ enabled: true, consolidation: false, agentsOff: [] })).toThrow();
    expect(() => parseLearningSettings({ enabled: true, consolidation: false, agentsOff: [1] })).toThrow();
    expect(() => parseLearnFromChatInput({ agentId: "" })).toThrow();
  });
});
