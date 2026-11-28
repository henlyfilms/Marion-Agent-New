import {
  UNIVERSAL_MEMORY_LIMIT,
  UNIVERSAL_MEMORY_TEXT_LIMIT,
  UNIVERSAL_SKILL_LIMIT,
  type UniversalMemoryRefusal,
} from "@openbot/contracts/ipc";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { sourceText } from "@openbot/i18n/source";
import { Effect } from "effect";
import { z } from "zod";
import type { DynamicToolCallParams } from "../protocol";
import { openBotToolFailure, openBotToolResult } from "./routine-tools";
import { ToolOperationFailed } from "./tool-operation";
import type { UniversalTeamSource } from "./universal-team-source";

export const SET_UNIVERSAL_SKILL_TOOL = "set_universal_skill";

export const setUniversalSkillSchema = z.strictObject({
  skillId: z.string().trim().min(1).max(200).describe("A local skill id (local-skill-…) from list_local_skills."),
  universal: z.boolean().describe("True: every agent, also new agents, gets the skill. False: stop sharing it."),
});

const REFUSAL_KEYS = {
  empty: "error.backend.universalMemoryEmpty",
  "too-long": "error.backend.universalMemoryTooLong",
  full: "error.backend.universalMemoryFull",
  locked: "error.backend.universalMemoryLocked",
  missing: "error.backend.universalMemoryMissing",
  duplicate: "error.backend.universalMemoryDuplicate",
} as const satisfies Record<UniversalMemoryRefusal, string>;

export function universalMemoryRefusalText(refusal: UniversalMemoryRefusal): string {
  return sourceText(REFUSAL_KEYS[refusal], {
    limit: refusal === "full" ? UNIVERSAL_MEMORY_LIMIT : UNIVERSAL_MEMORY_TEXT_LIMIT,
  });
}

function isUniversalMemoryId(value: unknown): value is string {
  return isString(value) && value.startsWith("umem-");
}

export const handleUniversalTeamTool = Effect.fn("UniversalTeamTools.handle")(function* (
  params: DynamicToolCallParams,
  senderAgentId: string,
  source: UniversalTeamSource | null,
) {
  const args = isDynamicRecord(params.arguments) ? params.arguments : {};
  const actor = { byOwner: false, agentId: senderAgentId };
  const fail = (cause: unknown) => new ToolOperationFailed({ cause });
  if (params.tool === SET_UNIVERSAL_SKILL_TOOL) {
    if (!source) return openBotToolFailure(sourceText("error.backend.universalTeamUnavailable", {}));
    const input = setUniversalSkillSchema.parse(args);
    const result = yield* source.setSkill(input).pipe(Effect.mapError((failure) => fail(failure.cause)));
    if ("refusal" in result)
      return openBotToolFailure(sourceText("error.backend.universalSkillFull", { limit: UNIVERSAL_SKILL_LIMIT }));
    return openBotToolResult({ status: input.universal ? "universal" : "not universal", skillIds: result.skillIds });
  }
  const universalRemember = params.tool === "remember" && args.universal === true;
  const universalForget = params.tool === "forget_memory" && isUniversalMemoryId(args.memoryId);
  const universalList = params.tool === "list_memories" && args.universal === true;
  if (!universalRemember && !universalForget && !universalList) return null;
  if (!source) return openBotToolFailure(sourceText("error.backend.universalTeamUnavailable", {}));
  if (universalList)
    return openBotToolResult({
      universalMemories: source.memories().map((memory) => ({
        memoryId: memory.id,
        text: memory.text,
        locked: memory.locked,
        updatedAt: memory.updatedAt,
      })),
    });
  if (universalForget) {
    const edit = yield* source
      .changeMemory({ action: "delete", id: String(args.memoryId) }, actor)
      .pipe(Effect.mapError((failure) => fail(failure.cause)));
    return edit.ok
      ? openBotToolResult({ status: "forgotten", memoryId: args.memoryId })
      : openBotToolFailure(universalMemoryRefusalText(edit.refusal));
  }
  if (!isString(args.text)) return openBotToolFailure(sourceText("error.backend.memoryTextRequired"));
  const edit = yield* (
    isUniversalMemoryId(args.memoryId)
      ? source.changeMemory({ action: "update", id: args.memoryId, text: args.text }, actor)
      : source.changeMemory({ action: "add", text: args.text }, actor)
  ).pipe(Effect.mapError((failure) => fail(failure.cause)));
  if (!edit.ok) return openBotToolFailure(universalMemoryRefusalText(edit.refusal));
  return openBotToolResult({
    status: edit.created ? "saved" : "updated",
    memoryId: edit.memory?.id ?? null,
    universal: true,
  });
});

export function isUniversalTeamToolCall(params: DynamicToolCallParams): boolean {
  if (params.tool === SET_UNIVERSAL_SKILL_TOOL) return true;
  const args = isDynamicRecord(params.arguments) ? params.arguments : {};
  return (
    (params.tool === "remember" && args.universal === true) ||
    (params.tool === "forget_memory" && isUniversalMemoryId(args.memoryId)) ||
    (params.tool === "list_memories" && args.universal === true)
  );
}
