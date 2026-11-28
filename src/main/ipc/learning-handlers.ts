import type {
  DecideLearningInput,
  LearnFromChatResult,
  LearningOverview,
  LearningResult,
  LearningSettings,
  UndoLearningInput,
} from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import {
  parseDecideLearningInput,
  parseLearnFromChatInput,
  parseLearningSettings,
  parseUndoLearningInput,
} from "./learning-inputs";

export interface LearningIpcDependencies {
  overview(): Effect.Effect<LearningOverview | null>;
  decide(input: DecideLearningInput): Effect.Effect<LearningResult>;
  undo(input: UndoLearningInput): Effect.Effect<LearningResult>;
  setSettings(settings: LearningSettings): Effect.Effect<LearningSettings>;
  learnFromChat(agentId: string): Effect.Effect<LearnFromChatResult>;
}

export function learningIpcHandlers(learning: LearningIpcDependencies): Pick<IpcGroupHandlers, "learning"> {
  return {
    learning: {
      overview: handler(() => Effect.runPromise(learning.overview())),
      decide: payloadHandler(parseDecideLearningInput, (input) => Effect.runPromise(learning.decide(input))),
      undo: payloadHandler(parseUndoLearningInput, (input) => Effect.runPromise(learning.undo(input))),
      setSettings: payloadHandler(parseLearningSettings, (settings) =>
        Effect.runPromise(learning.setSettings(settings)),
      ),
      learnFromChat: payloadHandler(parseLearnFromChatInput, (input) =>
        Effect.runPromise(learning.learnFromChat(input.agentId)),
      ),
    },
  };
}
