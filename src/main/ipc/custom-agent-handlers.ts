import { Effect, Semaphore } from "effect";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { CustomAgentChanges } from "../custom-agent-changes";
import { parseCheckCustomAgent, parseDeleteCustomAgent, parseSaveCustomAgent } from "./custom-agent-inputs";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

export interface CustomAgentIpcDependencies {
  changes: CustomAgentChanges;
}

export function customAgentIpcHandlers({
  changes,
}: CustomAgentIpcDependencies): Pick<IpcGroupHandlers, "customAgents"> {
  const checks = Semaphore.makeUnsafe(1);
  return {
    customAgents: {
      list: scopedQueryHandler(() => Effect.runPromise(changes.list())),
      usage: handler(() => Effect.runPromise(changes.usage())),
      save: scopedHandler(parseSaveCustomAgent, (input) => runCauseEffect(changes.save(input))),
      delete: scopedHandler(parseDeleteCustomAgent, ({ id }) => runCauseEffect(changes.remove(id))),
      check: payloadHandler(parseCheckCustomAgent, (input) => {
        return runCauseEffect(checks.withPermit(changes.check(input)));
      }),
    },
  };
}
