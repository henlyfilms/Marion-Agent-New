import { INPUT_LIMITS } from "@marion/contracts/input-limits";
import { MISSION_LIMITS } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { z } from "zod";
import { marionToolFailure, marionToolResult } from "../agent/routine-tools";
import { failureText, type MissionRunner } from "./mission-runner";

const MISSION_GET_TOOL = "mission_get";
const MISSION_CLOSE_TOOL = "mission_close_criterion";
const MISSION_PROGRESS_TOOL = "mission_progress";
const MISSION_BLOCK_TOOL = "mission_block";
const MISSION_PROPOSE_TOOL = "mission_propose";

const closeSchema = z.strictObject({
  criterionId: z.string().min(1).max(INPUT_LIMITS.identifier),
  evidence: z
    .string()
    .trim()
    .min(1)
    .max(MISSION_LIMITS.evidence)
    .describe("The real proof: a test result, a file path, a link or a command output."),
});
const progressSchema = z.strictObject({
  note: z.string().trim().min(1).max(MISSION_LIMITS.note).describe("What changed in this turn, in one or two lines."),
});
const blockSchema = z.strictObject({
  reason: z
    .string()
    .trim()
    .min(1)
    .max(MISSION_LIMITS.reason)
    .describe("Why you cannot continue, and what the owner must do."),
});
const proposeSchema = z.strictObject({
  objective: z.string().trim().min(1).max(MISSION_LIMITS.objective),
  criteria: z.array(z.string().trim().min(1).max(MISSION_LIMITS.criterion)).min(1).max(MISSION_LIMITS.criteria),
  deadline: z.string().min(1).max(64).describe("ISO time, such as 2026-12-16T07:00:00Z."),
  budgetTokens: z
    .number()
    .int()
    .min(MISSION_LIMITS.minTokens)
    .max(MISSION_LIMITS.maxTokens)
    .optional()
    .describe("Token ceiling. Give this or budgetPlanPercent."),
  budgetPlanPercent: z
    .number()
    .min(MISSION_LIMITS.minPlanPercent)
    .max(MISSION_LIMITS.maxPlanPercent)
    .optional()
    .describe("Ceiling as a percent of the provider plan's weekly limit."),
});

export const MISSION_TOOL_DEFINITIONS = [
  {
    name: MISSION_GET_TOOL,
    description:
      "Read your active mission: objective, acceptance criteria with ids, time left and budget left. Read-only.",
    shape: {},
  },
  {
    name: MISSION_CLOSE_TOOL,
    description:
      "Close one acceptance criterion of your running mission, only when it is met. Give the real evidence. The mission ends as done when all criteria are closed.",
    shape: closeSchema.shape,
  },
  {
    name: MISSION_PROGRESS_TOOL,
    description:
      "Record real progress on your running mission that does not close a criterion yet. A repeated note is not progress. After 3 turns without progress the mission asks you for a reason.",
    shape: progressSchema.shape,
  },
  {
    name: MISSION_BLOCK_TOOL,
    description:
      "Stop your running mission when you cannot continue without the owner. Give the reason. The owner gets an urgent card and a notification. Then end your turn.",
    shape: blockSchema.shape,
  },
  {
    name: MISSION_PROPOSE_TOOL,
    description:
      "Propose an overnight mission for yourself when the owner asks for long unattended work: objective, acceptance criteria, deadline and a compute budget. It is saved as a draft; only the owner can start it.",
    shape: proposeSchema.shape,
  },
] as const;

export const MISSION_TOOL_NAMES: ReadonlySet<string> = new Set(MISSION_TOOL_DEFINITIONS.map((tool) => tool.name));

function parseFailure(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
}

export const handleMissionTool = Effect.fn("MissionTools.handle")(function* (
  tool: string,
  args: unknown,
  missions: MissionRunner | null,
  agentId: string,
) {
  if (!MISSION_TOOL_NAMES.has(tool)) return null;
  if (!missions) return marionToolFailure("Missions are not available here.");
  const operation = Effect.gen(function* () {
    if (tool === MISSION_GET_TOOL) return marionToolResult({ mission: missions.toolGet(agentId) });
    if (tool === MISSION_CLOSE_TOOL) {
      const input = closeSchema.safeParse(args ?? {});
      if (!input.success) return marionToolFailure(parseFailure(input.error));
      return marionToolResult({
        result: yield* missions.toolCloseCriterion(agentId, input.data.criterionId, input.data.evidence),
      });
    }
    if (tool === MISSION_PROGRESS_TOOL) {
      const input = progressSchema.safeParse(args ?? {});
      if (!input.success) return marionToolFailure(parseFailure(input.error));
      return marionToolResult({ result: yield* missions.toolProgress(agentId, input.data.note) });
    }
    if (tool === MISSION_BLOCK_TOOL) {
      const input = blockSchema.safeParse(args ?? {});
      if (!input.success) return marionToolFailure(parseFailure(input.error));
      return marionToolResult({ result: yield* missions.toolBlock(agentId, input.data.reason) });
    }
    const input = proposeSchema.safeParse(args ?? {});
    if (!input.success) return marionToolFailure(parseFailure(input.error));
    const { budgetTokens, budgetPlanPercent, ...rest } = input.data;
    if ((budgetTokens === undefined) === (budgetPlanPercent === undefined))
      return marionToolFailure("Give exactly one budget: budgetTokens or budgetPlanPercent.");
    const budget =
      budgetTokens === undefined
        ? { kind: "plan-percent" as const, limit: budgetPlanPercent ?? MISSION_LIMITS.minPlanPercent }
        : { kind: "tokens" as const, limit: budgetTokens };
    return marionToolResult({ result: yield* missions.toolPropose({ agentId, ...rest, budget }) });
  });
  return yield* operation.pipe(
    Effect.catchTag("MissionToolRefused", (failure) => Effect.succeed(marionToolFailure(failure.message))),
    Effect.catchTag("MissionOperationFailed", (failure) => Effect.succeed(marionToolFailure(failureText(failure)))),
  );
});
