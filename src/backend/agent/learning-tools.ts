import { type LearningEvidence, type LearningScope, learningAgentScope } from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";
import { z } from "zod";
import {
  asksToRemember,
  isLessonText,
  isLockedRule,
  isOwnerCorrection,
  LEARNING_LIMITS,
  lessonText,
  type ProposalDraft,
} from "../learning/learning-rules";
import type { SubmitSummary } from "../learning/learning-service";
import type { DynamicToolCallParams } from "../protocol";
import { type OpenBotToolResponse, openBotToolFailure, openBotToolResult } from "./routine-tools";

export const PROPOSE_LEARNING_TOOL = "propose_learning";

export const proposeLearningSchema = z.strictObject({
  target: z
    .enum(["memory", "lesson"])
    .describe("memory: a lasting fact. lesson: a reusable rule, written as When X, do Y."),
  operation: z.enum(["add", "update", "retire"]),
  targetId: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("The memory id to update or retire, from list_memories."),
  text: z.string().trim().max(LEARNING_LIMITS.proposalTextCharacters).optional(),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(LEARNING_LIMITS.proposalReasonCharacters)
    .describe("What in the chat shows this, in one short sentence."),
  universal: z.boolean().optional().describe("True: a fact or lesson for the whole team."),
  durability: z.enum(["durable", "semi", "ephemeral"]).optional(),
});

export const PROPOSE_LEARNING_TOOL_DEFINITION = {
  name: PROPOSE_LEARNING_TOOL,
  description:
    "Propose a memory or a lesson for the owner to approve in Learning. Nothing changes until the owner approves it. Use it when you learned something lasting from a correction, a result that worked, or a repeated failure. Do not propose rules about approvals, permissions, effort, the provider or model, or secrets: they are refused.",
  shape: proposeLearningSchema.shape,
};

export interface LearningToolHost {
  enabled(agentId: string): boolean;
  ownerMessage(
    agentId: string,
    threadId: string,
    turnId: string,
  ): { readonly id: string; readonly text: string } | null;
  submit(
    drafts: readonly ProposalDraft[],
    evidence: readonly LearningEvidence[],
  ): Effect.Effect<SubmitSummary, unknown>;
}

const EXPLICIT_FORGET = /\b(?:forget|delete|remove|erase)\b/iu;

function summaryResult(summary: SubmitSummary): OpenBotToolResponse {
  if (summary.blocked > 0)
    return openBotToolFailure(
      "Learning refused this change: it touches a locked rule, an unknown item, or a full list. Do not try again.",
    );
  if (summary.confirmed > 0) return openBotToolResult({ status: "confirmed", note: "This is already known." });
  if (summary.applied > 0) return openBotToolResult({ status: "saved" });
  return openBotToolResult({
    status: "proposed",
    note: "The owner sees this in Learning and decides. Do not tell the owner that it is saved.",
  });
}

export const handleLearningTool = Effect.fn("LearningTools.handle")(function* (
  params: DynamicToolCallParams,
  agentId: string,
  host: LearningToolHost | null,
): Effect.fn.Return<OpenBotToolResponse | null> {
  if (params.tool !== PROPOSE_LEARNING_TOOL && params.tool !== "remember" && params.tool !== "forget_memory")
    return null;
  if (!host?.enabled(agentId)) {
    return params.tool === PROPOSE_LEARNING_TOOL
      ? openBotToolFailure("Learning is off for you, so there is nothing to propose.")
      : null;
  }
  const owner = host.ownerMessage(agentId, params.threadId, params.turnId);
  const evidence: LearningEvidence[] = owner
    ? [{ agentId, threadId: params.threadId || null, messageId: owner.id }]
    : [];
  const signal: ProposalDraft["signal"] = owner && isOwnerCorrection(owner.text) ? "correction" : "consolidation";
  const args = isDynamicRecord(params.arguments) ? params.arguments : {};
  const scopeOf = (universal: unknown): LearningScope =>
    universal === true ? "universal" : learningAgentScope(agentId);

  if (params.tool === PROPOSE_LEARNING_TOOL) {
    const parsed = proposeLearningSchema.safeParse(args);
    if (!parsed.success)
      return openBotToolFailure(`${z.prettifyError(parsed.error)}\nCorrect the arguments and retry.`);
    const input = parsed.data;
    if (input.operation !== "add" && !input.targetId)
      return openBotToolFailure("targetId is required to change an item.");
    if (input.operation !== "retire" && !input.text) return openBotToolFailure("text is required.");
    const text = input.text ?? "";
    const draft: ProposalDraft = {
      scope: scopeOf(input.universal),
      target: input.target,
      operation: input.operation,
      targetId: input.targetId ?? null,
      relatedIds: [],
      text: input.target === "lesson" && text ? lessonText(text) : text,
      reason: input.reason,
      signal,
      durability: input.durability ?? "durable",
    };
    return summaryResult(yield* host.submit([draft], evidence).pipe(Effect.orElseSucceed(() => emptySummary(1))));
  }

  const explicit =
    owner !== null && (params.tool === "remember" ? asksToRemember(owner.text) : EXPLICIT_FORGET.test(owner.text));
  const lockedText = params.tool === "remember" && isString(args.text) && isLockedRule(args.text);
  if (explicit && !lockedText) return null;
  const memoryId = isString(args.memoryId) && args.memoryId.length > 0 ? args.memoryId : null;
  if (params.tool === "forget_memory") {
    if (!memoryId) return null;
    const draft: ProposalDraft = {
      scope: memoryId.startsWith("umem-") ? "universal" : learningAgentScope(agentId),
      target: "memory",
      operation: "retire",
      targetId: memoryId,
      relatedIds: [],
      text: "",
      reason: "The agent wants to forget this memory.",
      signal,
      durability: "durable",
    };
    return summaryResult(yield* host.submit([draft], evidence).pipe(Effect.orElseSucceed(() => emptySummary(1))));
  }
  if (!isString(args.text) || !args.text.trim()) return null;
  const text = args.text.trim();
  const draft: ProposalDraft = {
    scope: memoryId?.startsWith("umem-") ? "universal" : scopeOf(args.universal),
    target: isLessonText(text) ? "lesson" : "memory",
    operation: memoryId ? "update" : "add",
    targetId: memoryId,
    relatedIds: [],
    text,
    reason: "The agent wants to remember this.",
    signal: explicit ? "explicit" : signal,
    durability: "durable",
  };
  return summaryResult(yield* host.submit([draft], evidence).pipe(Effect.orElseSucceed(() => emptySummary(1))));
});

function emptySummary(blocked: number): SubmitSummary {
  return { queued: 0, applied: 0, confirmed: 0, blocked };
}
