import { buildRoutineCalendar, type RoutineCalendarSource } from "@openbot/team-client/routine-calendar";
import type { AgentService } from "../../backend/agent-service";
import { runCauseEffect } from "../../backend/effect-boundary";
import { localRoutineCalendarSource } from "../local-routine-calendar";
import type { RemoteWorkflowError } from "../remote-service-effects";
import {
  parseAgentId,
  parseCreateRoutine,
  parseDeleteRoutine,
  parseListRoutineRuns,
  parseRoutineCalendar,
  parseTestRoutine,
  parseUpdateRoutine,
} from "./agent-inputs";
import type { IpcGroupHandlers } from "./define-ipc-group";
import { scopedHandler } from "./scoped-handler";

interface RoutineIpcDependencies {
  service: AgentService;
}

export function routineIpcHandlers({ service }: RoutineIpcDependencies): Pick<IpcGroupHandlers, "agentRoutines"> {
  return {
    agentRoutines: {
      listRoutines: scopedHandler(parseAgentId, (agentId) => service.listRoutines(agentId)),
      createRoutine: scopedHandler(parseCreateRoutine, (parsed) => service.createRoutine(parsed)),
      updateRoutine: scopedHandler(parseUpdateRoutine, (parsed) => service.updateRoutine(parsed)),
      deleteRoutine: scopedHandler(parseDeleteRoutine, (parsed) => runCauseEffect(service.deleteRoutine(parsed))),
      testRoutine: scopedHandler(parseTestRoutine, (parsed) => runCauseEffect(service.testRoutine(parsed))),
      listRoutineRuns: scopedHandler(parseListRoutineRuns, (parsed) => service.listRoutineRuns(parsed, true)),
      automationRunCommand: scopedHandler(parseTestRoutine, (parsed) => service.automationRunCommand(parsed)),
      routineCalendar: scopedHandler(parseRoutineCalendar, (input) =>
        calendar(input, localRoutineCalendarSource(service)),
      ),
    },
  };
}

function calendar(input: { from: string; to: string }, source: RoutineCalendarSource<RemoteWorkflowError>) {
  return runCauseEffect(
    buildRoutineCalendar({ from: new Date(input.from), to: new Date(input.to) }, new Date(), source),
  );
}
