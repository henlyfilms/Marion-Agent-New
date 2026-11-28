import type { EventRoutine } from "./ipc-events";
import type { RoutineRun } from "./ipc-routines";

export const ROUTINE_FLOW_STEP_STATUSES = ["running", "succeeded", "failed", "skipped", "cancelled"] as const;
export type RoutineFlowStepStatus = (typeof ROUTINE_FLOW_STEP_STATUSES)[number];

export interface RoutineFlowLink {
  id: string;
  routineId: string;
  fromAgentId: string;
  toAgentId: string;
  instruction: string;
  createdAt: string;
}

export interface RoutineFlowStep {
  id: string;
  runId: string;
  agentId: string;
  deliveryId: string | null;
  input: string;
  output: string | null;
  status: RoutineFlowStepStatus;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RoutineFlowPosition {
  nodeKey: string;
  x: number;
  y: number;
}

export type RoutineFlowRoutineInfo = Omit<EventRoutine, "owner"> & { agentId: string };

export interface RoutineFlowRoutine {
  routine: RoutineFlowRoutineInfo;
  recentRuns: RoutineRun[];
  upcomingRuns: string[];
  steps: RoutineFlowStep[];
}

export interface RoutineFlowCanvas {
  agentId: string;
  routines: RoutineFlowRoutine[];
  links: RoutineFlowLink[];
  positions: RoutineFlowPosition[];
  placedAgentIds: string[];
}

export interface SaveRoutineFlowPositionInput {
  agentId: string;
  nodeKey: string;
  x: number;
  y: number;
}

export interface RemoveRoutineFlowPositionInput {
  agentId: string;
  nodeKey: string;
}

export interface ConnectRoutineFlowInput {
  routineId: string;
  fromAgentId: string;
  toAgentId: string;
  instruction?: string;
}

export interface DisconnectRoutineFlowInput {
  linkId: string;
}

export interface UpdateRoutineFlowLinkInput {
  linkId: string;
  instruction: string;
}

export interface StopRoutineFlowRunInput {
  routineId: string;
  runId: string;
}
