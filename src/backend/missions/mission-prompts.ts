import { type Mission, type MissionEnding, openMissionCriteria } from "@marion/contracts/ipc";
import { missionBudgetLeftText, missionTimeLeftText } from "./mission-format";
import type { MissionTurnKind } from "./mission-store";

const TOOLS_LINE =
  "Close a criterion only when it is met, with marion.mission_close_criterion and the real evidence (a test result, a file path, a link, a command output). Record other progress with marion.mission_progress. Read the mission with marion.mission_get.";
const RULE_LINE =
  "You cannot end the mission while criteria are open and time and budget remain. Do not ask whether to continue: Marion Agent gives you the next turn. If you cannot continue without the owner, call marion.mission_block with the reason and end your turn.";
const NOTE_HEADER = "Marion Agent mission note, not a message from the owner.";

function criteriaLines(mission: Mission): string[] {
  return mission.criteria.map(
    (criterion) => `- [${criterion.closedAt === null ? "open" : "closed"}] ${criterion.id}: ${criterion.text}`,
  );
}

function statusLines(mission: Mission, now: number): string[] {
  const open = openMissionCriteria(mission).length;
  return [
    `Objective: ${mission.objective}`,
    `Acceptance criteria (${mission.criteria.length - open} of ${mission.criteria.length} closed):`,
    ...criteriaLines(mission),
    `Time left: ${missionTimeLeftText(mission, now)} (deadline ${mission.deadline}).`,
    `Budget left: ${missionBudgetLeftText(mission)}.`,
  ];
}

const ENDING_TEXT: Record<MissionEnding, string> = {
  "out-of-time": "the deadline has passed",
  "out-of-budget": "the compute budget is used",
};

export function missionTurnPrompt(kind: MissionTurnKind, mission: Mission, now: number, answer: string | null): string {
  switch (kind) {
    case "start":
      return [
        "Marion Agent mission. The owner started this mission for you. Work on it until every acceptance criterion is closed.",
        ...statusLines(mission, now),
        TOOLS_LINE,
        RULE_LINE,
      ].join("\n");
    case "continue":
      return [
        NOTE_HEADER,
        "The mission continues. Work on the open criteria now, from where you stopped. Do not repeat finished work.",
        ...(mission.turnsWithoutProgress > 0
          ? [
              `Your last ${mission.turnsWithoutProgress} mission turn(s) made no progress. Close a criterion or record real progress this turn.`,
            ]
          : []),
        ...statusLines(mission, now),
        TOOLS_LINE,
        RULE_LINE,
      ].join("\n");
    case "reason":
      return [
        NOTE_HEADER,
        `The mission made no progress in ${mission.turnsWithoutProgress} turns. Do not start new work. Call marion.mission_block now with the exact reason and what the owner must do. Then end your turn.`,
        ...statusLines(mission, now),
      ].join("\n");
    case "report":
      return [
        NOTE_HEADER,
        `The mission has ended because ${ENDING_TEXT[mission.ending ?? "out-of-time"]}. Do not start new work. Write the final report for the owner now: what is done, with its evidence, what is still open, and what the owner must do next.`,
        ...statusLines(mission, now),
      ].join("\n");
    case "answer":
      return [
        "Marion Agent mission. The owner answered the block of this mission:",
        answer ?? "",
        "The mission continues. Use the answer and work on the open criteria now.",
        ...statusLines(mission, now),
        TOOLS_LINE,
        RULE_LINE,
      ].join("\n");
  }
}

export function missionToolSummary(mission: Mission, now: number): string {
  return [`Mission ${mission.id} is ${mission.state}.`, ...statusLines(mission, now)].join("\n");
}
