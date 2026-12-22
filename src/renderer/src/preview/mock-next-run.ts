import type { RoutineSchedule } from "@marion/contracts/ipc";
import {
  nextRoutineOccurrence,
  normalizeRoutineSchedule,
  routineOnceInstant,
} from "@marion/team-client/routine-schedule";

export function mockNextRun(input: { schedule: RoutineSchedule; timezone: string; active: boolean }): string {
  const now = new Date();
  const schedule = normalizeRoutineSchedule(input.schedule, now);
  const next =
    schedule.kind === "once" && !input.active
      ? routineOnceInstant(schedule, input.timezone)
      : nextRoutineOccurrence(schedule, input.timezone, now);
  return next.toISOString();
}
