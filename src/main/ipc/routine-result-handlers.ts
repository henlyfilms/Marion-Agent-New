import { Effect } from "effect";
import { runCauseEffect } from "../../backend/effect-boundary";
import type { RoutineResultsHandle } from "../../backend/routine-results/routine-results";
import { type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import {
  parseResendRoutineResult,
  parseRoutineResultRoutine,
  parseSetRoutineResultDestination,
} from "./routine-result-inputs";
import { scopedHandler, scopedQueryHandler } from "./scoped-handler";

interface RoutineResultIpcDependencies {
  routineResults: RoutineResultsHandle;
}

export function routineResultIpcHandlers({
  routineResults,
}: RoutineResultIpcDependencies): Pick<IpcGroupHandlers, "routineResults"> {
  return {
    routineResults: {
      options: scopedQueryHandler(() => Effect.runPromise(routineResults.options())),
      destination: scopedHandler(parseRoutineResultRoutine, (input) =>
        runCauseEffect(routineResults.destination(input)),
      ),
      setDestination: scopedHandler(parseSetRoutineResultDestination, (input) =>
        runCauseEffect(routineResults.setDestination(input)),
      ),
      deliveries: payloadHandler(parseRoutineResultRoutine, (input) =>
        runCauseEffect(routineResults.deliveries(input)),
      ),
      resend: payloadHandler(parseResendRoutineResult, (input) => runCauseEffect(routineResults.resend(input))),
    },
  };
}
