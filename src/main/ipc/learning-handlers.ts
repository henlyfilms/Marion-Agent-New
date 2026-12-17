import type {
  DecideSkillProposalInput,
  LearnFromChatResult,
  LearningOverview,
  LearningResult,
  LearningSettings,
  UndoLearningInput,
} from "@marion/contracts/ipc";
import { Effect } from "effect";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import {
  parseDecideSkillProposalInput,
  parseLearnFromChatInput,
  parseLearningSettings,
  parseUndoLearningInput,
} from "./learning-inputs";

export interface LearningIpcDependencies {
  overview(): Effect.Effect<LearningOverview | null>;
  undo(input: UndoLearningInput): Effect.Effect<LearningResult>;
  setSettings(settings: LearningSettings): Effect.Effect<LearningSettings>;
  learnFromChat(agentId: string): Effect.Effect<LearnFromChatResult>;
  decideSkillProposal(input: DecideSkillProposalInput): Effect.Effect<LearningResult>;
}

export function learningIpcHandlers(learning: LearningIpcDependencies): Pick<IpcGroupHandlers, "learning"> {
  return {
    learning: {
      overview: handler(() => Effect.runPromise(learning.overview())),
      undo: payloadHandler(parseUndoLearningInput, (input) => Effect.runPromise(learning.undo(input))),
      setSettings: payloadHandler(parseLearningSettings, (settings) =>
        Effect.runPromise(learning.setSettings(settings)),
      ),
      learnFromChat: payloadHandler(parseLearnFromChatInput, (input) =>
        Effect.runPromise(learning.learnFromChat(input.agentId)),
      ),
      decideSkillProposal: payloadHandler(parseDecideSkillProposalInput, (input) =>
        Effect.runPromise(learning.decideSkillProposal(input)),
      ),
    },
  };
}
