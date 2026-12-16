import type {
  MarionDesktopApi,
  RoutineFields,
  RoutineLimitPolicy,
  RoutineMissedPolicy,
  RoutineRunFields,
  RoutineRunPlace,
  RoutineSchedule,
  TestRoutineInput,
} from "@marion/contracts/ipc";
import type { EventRoutine, EventRoutineOwner, EventRoutineTriggerInput } from "@marion/contracts/ipc-events";
import type { EventRoutinesApi, RoutineWebhooksApi } from "./routine-webhooks-api";

interface RoutineSaveInput {
  routineId: string | null;
  name: string;
  instruction: string;
  active: boolean;
  timezone: string;
  schedule: RoutineSchedule;
  limitPolicy?: RoutineLimitPolicy;
  missedPolicy?: RoutineMissedPolicy;
  runIn?: RoutineRunPlace;
  lowPriority?: boolean;
  trigger?: EventRoutineTriggerInput;
}

export type RoutineEditorRecord = RoutineFields | EventRoutine;

interface RoutineSaveResult {
  routine: RoutineEditorRecord;
  secret: string | null;
}

export interface RoutinesPort {
  ownerId: string;
  ownerNoun: "agent" | "channel";
  limitPolicy: boolean;
  missedPolicy: boolean;
  onceSchedule: boolean;
  runIn: boolean;
  lowPriority: boolean;
  list: () => Promise<RoutineEditorRecord[]>;
  listRuns: (routineId: string, limit: number) => Promise<RoutineRunFields[]>;
  save: (input: RoutineSaveInput) => Promise<RoutineSaveResult>;
  remove: (routineId: string) => Promise<void>;
  test: (routineId: string) => Promise<void>;
  runCommand?: (routineId: string) => Promise<string>;
  subscribe: (reload: () => void) => () => void;
  events?: { owner: EventRoutineOwner; api: RoutineWebhooksApi };
}

export type AgentRoutinesApi = Pick<
  MarionDesktopApi["agent"],
  "listRoutines" | "listRoutineRuns" | "createRoutine" | "updateRoutine" | "deleteRoutine" | "testRoutine" | "onEvent"
>;

export function agentRoutinesPort(
  agentId: string,
  runCommand?: (input: TestRoutineInput) => Promise<string>,
  localHost = false,
  api: AgentRoutinesApi = window.marion.agent,
  runPlace = localHost,
  onceSchedule = localHost,
): RoutinesPort {
  return {
    ownerId: agentId,
    ownerNoun: "agent",
    limitPolicy: localHost,
    missedPolicy: localHost,
    onceSchedule,
    runIn: runPlace,
    lowPriority: localHost,
    list: () => api.listRoutines(agentId),
    listRuns: (routineId, limit) => api.listRoutineRuns({ agentId, routineId, limit }),
    save: ({
      routineId,
      name,
      instruction,
      active,
      timezone,
      schedule,
      limitPolicy,
      missedPolicy,
      runIn,
      lowPriority,
    }) => {
      const policy = {
        ...(localHost && limitPolicy ? { limitPolicy } : {}),
        ...(localHost && missedPolicy ? { missedPolicy } : {}),
        ...(runPlace && runIn ? { runIn } : {}),
        ...(localHost && lowPriority !== undefined ? { lowPriority } : {}),
      };
      return (
        routineId
          ? api.updateRoutine({ agentId, routineId, name, instruction, active, schedule, ...policy })
          : api.createRoutine({ agentId, name, instruction, active, timezone, schedule, ...policy })
      ).then((routine) => ({ routine, secret: null }));
    },
    remove: (routineId) => api.deleteRoutine({ agentId, routineId }),
    test: async (routineId) => {
      await api.testRoutine({ agentId, routineId });
    },
    ...(runCommand ? { runCommand: (routineId: string) => runCommand({ agentId, routineId }) } : {}),
    subscribe: (reload) => {
      const stopEvents = api.onEvent((event) => {
        if (event.type === "routines-changed" && event.agentId === agentId) reload();
      });
      return () => {
        stopEvents();
      };
    },
  };
}

export type ChannelRoutinesApi = Pick<
  MarionDesktopApi["agent"],
  | "listChannelRoutines"
  | "listChannelRoutineRuns"
  | "createChannelRoutine"
  | "updateChannelRoutine"
  | "deleteChannelRoutine"
  | "testChannelRoutine"
  | "onEvent"
>;

export function channelRoutinesPort(
  channelId: string,
  api: ChannelRoutinesApi = window.marion.agent,
  localHost = false,
  onceSchedule = localHost,
): RoutinesPort {
  return {
    ownerId: channelId,
    ownerNoun: "channel",
    limitPolicy: localHost,
    missedPolicy: localHost,
    onceSchedule,
    runIn: false,
    lowPriority: false,
    list: () => api.listChannelRoutines(channelId),
    listRuns: (routineId, limit) => api.listChannelRoutineRuns({ channelId, routineId, limit }),
    save: ({ routineId, name, instruction, active, timezone, schedule, limitPolicy, missedPolicy }) => {
      const policy = localHost
        ? { ...(limitPolicy ? { limitPolicy } : {}), ...(missedPolicy ? { missedPolicy } : {}) }
        : {};
      return (
        routineId
          ? api.updateChannelRoutine({ channelId, routineId, name, instruction, active, schedule, ...policy })
          : api.createChannelRoutine({ channelId, name, instruction, active, timezone, schedule, ...policy })
      ).then((routine) => ({ routine, secret: null }));
    },
    remove: (routineId) => api.deleteChannelRoutine({ channelId, routineId }),
    test: async (routineId) => {
      await api.testChannelRoutine({ channelId, routineId });
    },
    subscribe: (reload) =>
      api.onEvent((event) => {
        if (event.type === "channel-routines-changed" && event.channelId === channelId) reload();
      }),
  };
}

export function eventRoutinesPort(
  owner: EventRoutineOwner,
  api: EventRoutinesApi,
  legacy: Pick<
    RoutinesPort,
    "listRuns" | "subscribe" | "runCommand" | "missedPolicy" | "onceSchedule" | "runIn" | "lowPriority"
  >,
): RoutinesPort {
  const { runCommand } = legacy;
  return {
    ownerId: owner.id,
    ownerNoun: owner.kind,
    limitPolicy: true,
    missedPolicy: legacy.missedPolicy,
    onceSchedule: legacy.onceSchedule,
    runIn: legacy.runIn,
    lowPriority: owner.kind === "agent" && legacy.lowPriority,
    list: () => api.listRoutines({ owner }),
    listRuns: legacy.listRuns,
    events: { owner, api },
    save: ({
      routineId,
      name,
      instruction,
      active,
      timezone,
      schedule,
      trigger,
      limitPolicy,
      missedPolicy,
      runIn,
      lowPriority,
    }) =>
      api.saveRoutine({
        ...(routineId ? { id: routineId } : {}),
        owner,
        name,
        instruction,
        active,
        timezone,
        trigger: trigger ?? { kind: "schedule", schedule },
        ...(limitPolicy ? { limitPolicy } : {}),
        ...(legacy.missedPolicy && missedPolicy ? { missedPolicy } : {}),
        ...(legacy.runIn && runIn ? { runIn } : {}),
        ...(owner.kind === "agent" && legacy.lowPriority && lowPriority !== undefined ? { lowPriority } : {}),
      }),
    remove: (routineId) => api.deleteRoutine({ id: routineId, owner }),
    test: (routineId) => api.testRoutine({ id: routineId, owner }),
    ...(runCommand ? { runCommand } : {}),
    subscribe: legacy.subscribe,
  };
}
