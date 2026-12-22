import {
  type MarionDesktopApi,
  MISSION_LIMITS,
  type Mission,
  type MissionCriterion,
  missionEnded,
} from "@marion/contracts/ipc";
import { type SourceMessages, sourceText } from "@marion/i18n/source";

const ACTIVE: ReadonlySet<Mission["state"]> = new Set(["running", "paused", "blocked"]);

function nowIso(): string {
  return new Date().toISOString();
}

function refuse(
  key: Exclude<
    Extract<keyof SourceMessages, `error.mission.${string}`>,
    "error.mission.sendFailed" | "error.mission.turnFailed"
  >,
): never {
  throw new Error(sourceText(key));
}

function futureDeadline(deadline: string): string {
  const at = Date.parse(deadline);
  const now = Date.now();
  if (!Number.isFinite(at) || at <= now) refuse("error.mission.deadlinePast");
  if (at - now > MISSION_LIMITS.maxDurationMs) refuse("error.mission.deadlineFar");
  return new Date(at).toISOString();
}

export function mockMissions(seed: readonly Mission[], emit: (agentId: string) => void): MarionDesktopApi["missions"] {
  const missions = new Map<string, Mission>(structuredClone([...seed]).map((mission) => [mission.id, mission]));
  let sequence = missions.size;
  const save = (mission: Mission): Mission => {
    missions.set(mission.id, mission);
    emit(mission.agentId);
    return structuredClone(mission);
  };
  const find = (missionId: string): Mission => missions.get(missionId) ?? refuse("error.mission.notFound");
  return {
    list: async (agentId) => structuredClone([...missions.values()].filter((mission) => mission.agentId === agentId)),
    create: async (input) => {
      const deadline = futureDeadline(input.deadline);
      sequence += 1;
      const at = nowIso();
      return save({
        id: `mission-preview-${sequence}`,
        agentId: input.agentId,
        objective: input.objective,
        criteria: input.criteria.map((text, index) => ({
          id: `c-preview-${sequence}-${index}`,
          text,
          evidence: null,
          closedAt: null,
        })),
        deadline,
        budget: input.budget,
        state: "draft",
        proposedBy: "owner",
        createdAt: at,
        updatedAt: at,
        startedAt: null,
        endedAt: null,
        spent: { tokens: 0, planPercent: 0 },
        turns: 0,
        turnsWithoutProgress: 0,
        nextTurnAt: null,
        ending: null,
        blockedReason: null,
        lastNote: null,
      });
    },
    update: async (input) => {
      const mission = find(input.missionId);
      if (missionEnded(mission.state)) refuse("error.mission.ended");
      const previous = new Map(mission.criteria.map((criterion) => [criterion.id, criterion]));
      const criteria: MissionCriterion[] | undefined = input.criteria?.map((item, index) => {
        const kept = item.id === undefined ? undefined : previous.get(item.id);
        return kept && kept.text === item.text
          ? kept
          : { id: kept?.id ?? `c-edit-${Date.now()}-${index}`, text: item.text, evidence: null, closedAt: null };
      });
      return save({
        ...mission,
        ...(input.objective === undefined ? {} : { objective: input.objective }),
        ...(criteria === undefined ? {} : { criteria }),
        ...(input.deadline === undefined ? {} : { deadline: futureDeadline(input.deadline) }),
        ...(input.budget === undefined ? {} : { budget: input.budget }),
        updatedAt: nowIso(),
      });
    },
    act: async ({ missionId, action }) => {
      const mission = find(missionId);
      const at = nowIso();
      switch (action) {
        case "start":
          if (mission.state !== "draft") refuse("error.mission.cannotStart");
          if ([...missions.values()].some((other) => other.agentId === mission.agentId && ACTIVE.has(other.state)))
            refuse("error.mission.alreadyActive");
          if (Date.now() >= Date.parse(mission.deadline)) refuse("error.mission.deadlinePast");
          return save({ ...mission, state: "running", startedAt: at, updatedAt: at });
        case "pause":
          if (mission.state !== "running" && mission.state !== "blocked") refuse("error.mission.cannotPause");
          return save({ ...mission, state: "paused", nextTurnAt: null, updatedAt: at });
        case "resume":
          if (mission.state !== "paused" && mission.state !== "blocked") refuse("error.mission.cannotResume");
          return save({ ...mission, state: "running", blockedReason: null, turnsWithoutProgress: 0, updatedAt: at });
        case "stop":
          if (missionEnded(mission.state)) refuse("error.mission.ended");
          return save({ ...mission, state: "stopped", endedAt: at, nextTurnAt: null, updatedAt: at });
      }
    },
    answer: async ({ missionId }) => {
      const mission = find(missionId);
      if (mission.state !== "blocked") refuse("error.mission.cannotAnswer");
      return save({ ...mission, state: "running", blockedReason: null, turnsWithoutProgress: 0, updatedAt: nowIso() });
    },
    remove: async (missionId) => {
      const mission = find(missionId);
      if (ACTIVE.has(mission.state)) refuse("error.mission.cannotDelete");
      missions.delete(missionId);
      emit(mission.agentId);
    },
  };
}
