import type { Mission, MissionEndedState, MissionMessageKind, MissionState } from "@marion/contracts/ipc";
import type { TaskListItem } from "../conversation/TaskList";

export const MISSION_STATE_LABEL = {
  draft: "mission.state.draft",
  running: "mission.state.running",
  paused: "mission.state.paused",
  blocked: "mission.state.blocked",
  done: "mission.state.done",
  stopped: "mission.state.stopped",
  "out-of-time": "mission.state.outOfTime",
  "out-of-budget": "mission.state.outOfBudget",
} as const satisfies Record<MissionState, string>;

export const MISSION_ENDED_TEXT = {
  done: "mission.ended.done",
  stopped: "mission.ended.stopped",
  "out-of-time": "mission.ended.outOfTime",
  "out-of-budget": "mission.ended.outOfBudget",
} as const satisfies Record<MissionEndedState, string>;

export const MISSION_MARKER_LABELS = {
  start: "mission.marker.start",
  continue: "mission.marker.continue",
  reason: "mission.marker.reason",
  report: "mission.marker.report",
  answer: "mission.marker.answer",
} as const satisfies Record<MissionMessageKind, string>;

export const MISSION_STATE_TONE = {
  draft: "outline",
  running: "info-light",
  paused: "secondary",
  blocked: "warning-light",
  done: "success-light",
  stopped: "secondary",
  "out-of-time": "destructive-light",
  "out-of-budget": "destructive-light",
} as const satisfies Record<MissionState, string>;

export function missionItems(mission: Mission): TaskListItem[] {
  const firstOpen = mission.criteria.find((criterion) => criterion.closedAt === null)?.id;
  return mission.criteria.map((criterion) => ({
    id: criterion.id,
    label: criterion.text,
    state:
      criterion.closedAt !== null
        ? "done"
        : mission.state === "running" && criterion.id === firstOpen
          ? "active"
          : "pending",
  }));
}

export function missionClosedCount(mission: Mission): number {
  return mission.criteria.filter((criterion) => criterion.closedAt !== null).length;
}

export function missionMinutesLeft(mission: Mission, now: number): number {
  return Math.max(0, Math.floor((Date.parse(mission.deadline) - now) / 60_000));
}

export function missionActive(mission: Mission): boolean {
  return mission.state === "running" || mission.state === "paused" || mission.state === "blocked";
}
