import type { ServerSummary } from "@openbot/contracts/ipc";
import type {
  RoutineCalendarCreate,
  RoutineCalendarNewRoutine,
} from "@openbot/ui/features/conversation/RoutineCalendarCreateCard";
import { desktopChatEventRoutinesApi } from "../conversation/routine-webhooks-api";
import {
  type AgentRoutinesApi,
  agentRoutinesPort,
  eventRoutinesPort,
  type RoutinesPort,
} from "../conversation/routines-port";

function desktopAgentRoutinesApi(serverId: string): AgentRoutinesApi {
  const agent = window.openbot.agent;
  return {
    listRoutines: (agentId) => agent.listRoutines(agentId, serverId),
    listRoutineRuns: (input) => agent.listRoutineRuns(input, serverId),
    createRoutine: (input) => agent.createRoutine(input, serverId),
    updateRoutine: (input) => agent.updateRoutine(input, serverId),
    deleteRoutine: (input) => agent.deleteRoutine(input, serverId),
    testRoutine: (input) => agent.testRoutine(input, serverId),
    onEvent: agent.onEvent,
  };
}

export function scheduleRoutinePorts(
  server: ServerSummary | undefined,
): ((agentId: string) => RoutinesPort) | undefined {
  if (!server) return undefined;
  const api = desktopAgentRoutinesApi(server.id);
  const eventApi = desktopChatEventRoutinesApi(server, undefined);
  return (agentId) => {
    const legacy = agentRoutinesPort(agentId, undefined, true, api, true, true);
    return eventApi ? eventRoutinesPort({ kind: "agent", id: agentId }, eventApi, legacy) : legacy;
  };
}

export function scheduleRoutineCreate(
  ports: (agentId: string) => RoutinesPort,
  saved: () => void,
  placeFailed: () => void,
): RoutineCalendarCreate {
  const sample = ports("");
  return {
    fields: {
      onceSchedule: sample.onceSchedule,
      limitPolicy: sample.limitPolicy,
      missedPolicy: sample.missedPolicy,
      runIn: sample.runIn,
    },
    save: async (routine: RoutineCalendarNewRoutine) => {
      const port = ports(routine.agentId);
      const result = await port.save({
        routineId: null,
        name: routine.name,
        instruction: routine.instruction,
        active: true,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        schedule: routine.schedule,
        trigger: { kind: "schedule", schedule: routine.schedule },
        ...(routine.limitPolicy ? { limitPolicy: routine.limitPolicy } : {}),
        ...(routine.missedPolicy ? { missedPolicy: routine.missedPolicy } : {}),
        ...(port.runIn && routine.runIn ? { runIn: routine.runIn } : {}),
      });
      const place = result.routine.runIn ?? routine.runIn ?? "chat";
      if (port.runIn && place !== (routine.runIn ?? "chat")) placeFailed();
      saved();
    },
  };
}
