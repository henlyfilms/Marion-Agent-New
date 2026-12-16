import {
  type DecideLearningInput,
  LEARNING_AGENT_LIST_LIMIT,
  LEARNING_TEXT_LIMIT,
  type LearnFromChatInput,
  type LearningSettings,
  type UndoLearningInput,
} from "@marion/contracts/ipc";
import { type DynamicRecord, isString } from "@marion/contracts/runtime-values";
import { isObject, requireString } from "./validation";

function onlyKeys(value: DynamicRecord, keys: readonly string[], message: string): void {
  if (Object.keys(value).some((key) => !keys.includes(key))) throw new Error(message);
}

export function parseDecideLearningInput(value: unknown): DecideLearningInput {
  if (!isObject(value)) throw new Error("The learning decision is required.");
  onlyKeys(value, ["proposalId", "decision", "text"], "The learning decision is invalid.");
  const proposalId = requireString(value.proposalId, "proposalId");
  if (value.decision !== "approve" && value.decision !== "reject") throw new Error("The learning decision is invalid.");
  if (value.text === undefined) return { proposalId, decision: value.decision };
  if (!isString(value.text) || value.text.length > LEARNING_TEXT_LIMIT || value.decision !== "approve")
    throw new Error("The learning decision is invalid.");
  return { proposalId, decision: value.decision, text: value.text };
}

export function parseUndoLearningInput(value: unknown): UndoLearningInput {
  if (!isObject(value)) throw new Error("The learning undo is required.");
  if ("revisionId" in value) {
    onlyKeys(value, ["revisionId"], "The learning undo is invalid.");
    return { revisionId: requireString(value.revisionId, "revisionId") };
  }
  if ("instructionSplitAgentId" in value) {
    onlyKeys(value, ["instructionSplitAgentId"], "The learning undo is invalid.");
    return { instructionSplitAgentId: requireString(value.instructionSplitAgentId, "instructionSplitAgentId") };
  }
  onlyKeys(value, ["batchId"], "The learning undo is invalid.");
  return { batchId: requireString(value.batchId, "batchId") };
}

export function parseLearningSettings(value: unknown): LearningSettings {
  if (!isObject(value)) throw new Error("The learning settings are required.");
  onlyKeys(
    value,
    ["enabled", "consolidation", "autoSaveMemories", "learnEveryTurn", "agentsOff"],
    "The learning settings are invalid.",
  );
  if (
    typeof value.enabled !== "boolean" ||
    typeof value.consolidation !== "boolean" ||
    typeof value.autoSaveMemories !== "boolean" ||
    (value.learnEveryTurn !== undefined && typeof value.learnEveryTurn !== "boolean")
  )
    throw new Error("The learning settings are invalid.");
  if (!Array.isArray(value.agentsOff) || value.agentsOff.length > LEARNING_AGENT_LIST_LIMIT)
    throw new Error("The learning settings are invalid.");
  const agentsOff = value.agentsOff.map((agentId) => requireString(agentId, "agentsOff"));
  return {
    enabled: value.enabled,
    consolidation: value.consolidation,
    autoSaveMemories: value.autoSaveMemories,
    learnEveryTurn: value.learnEveryTurn ?? false,
    agentsOff: [...new Set(agentsOff)],
  };
}

export function parseLearnFromChatInput(value: unknown): LearnFromChatInput {
  if (!isObject(value)) throw new Error("The agent is required.");
  onlyKeys(value, ["agentId"], "The agent is invalid.");
  return { agentId: requireString(value.agentId, "agentId") };
}
