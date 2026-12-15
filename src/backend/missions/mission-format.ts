import type { Mission } from "@marion/contracts/ipc";

function durationText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export function missionTimeLeftText(mission: Pick<Mission, "deadline">, now: number): string {
  return durationText(Date.parse(mission.deadline) - now);
}

export function missionBudgetLeftText(mission: Pick<Mission, "budget" | "spent">): string {
  if (mission.budget.kind === "tokens") {
    const left = Math.max(0, mission.budget.limit - mission.spent.tokens);
    return `${left} of ${mission.budget.limit} tokens`;
  }
  const left = Math.max(0, mission.budget.limit - mission.spent.planPercent);
  return `${left.toFixed(1)} of ${mission.budget.limit}% of the plan`;
}
