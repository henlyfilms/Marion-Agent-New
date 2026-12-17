import { describe, expect, it } from "vitest";
import {
  parseDecideSkillProposalInput,
  parseLearnFromChatInput,
  parseLearningSettings,
  parseUndoLearningInput,
} from "./learning-inputs";

const SWITCHES = { channelSearch: false, otherChatsSearch: true, skillProposals: false };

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
        ...SWITCHES,
      }),
    ).toEqual({
      enabled: true,
      consolidation: false,
      learnEveryTurn: true,
      agentsOff: ["a"],
      ...SWITCHES,
    });
    expect(parseLearnFromChatInput({ agentId: "pip" })).toEqual({ agentId: "pip" });
    expect(parseDecideSkillProposalInput({ proposalId: "p1", accept: true })).toEqual({
      proposalId: "p1",
      accept: true,
    });
  });

  it("refuses extra keys, missing switches and bad settings", () => {
    expect(() => parseUndoLearningInput({ revisionId: "r1", batchId: "b1" })).toThrow();
    expect(() => parseUndoLearningInput({ instructionSplitAgentId: "a1", batchId: "b1" })).toThrow();
    expect(() => parseLearningSettings({ enabled: true, consolidation: "no", agentsOff: [] })).toThrow();
    expect(() => parseLearningSettings({ enabled: true, consolidation: false, agentsOff: [] })).toThrow();
    expect(() => parseLearningSettings({ enabled: true, consolidation: false, agentsOff: [1] })).toThrow();
    expect(() => parseLearnFromChatInput({ agentId: "" })).toThrow();
    const valid = { enabled: true, consolidation: false, learnEveryTurn: true, agentsOff: [], ...SWITCHES };
    expect(() => parseLearningSettings({ ...valid, channelSearch: "yes" })).toThrow();
    expect(() => parseLearningSettings({ ...valid, skillProposals: undefined })).toThrow();
    expect(() => parseLearningSettings({ ...valid, scope: "all" })).toThrow();
    expect(() => parseDecideSkillProposalInput({ proposalId: "p1", accept: "yes" })).toThrow();
    expect(() => parseDecideSkillProposalInput({ proposalId: "p1", accept: true, agentId: "x" })).toThrow();
  });
});
