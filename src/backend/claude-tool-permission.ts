import type { PermissionMode, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { INPUT_LIMITS } from "@openbot/contracts/input-limits";
import type { DynamicRecord } from "@openbot/contracts/runtime-values";
import { Effect } from "effect";

export const CLAUDE_PERMISSION_MODE = "auto" satisfies PermissionMode;

export const CLAUDE_TOOL_DECLINED = "The owner did not allow this tool call.";

export interface UndecidedClaudeTool {
  tool: string;
  command: string;
}

export function claudeToolCallText(toolName: string, toolInput: DynamicRecord): string {
  const text = `${toolName} ${JSON.stringify(toolInput)}`;
  return text.length > INPUT_LIMITS.messageText ? `${text.slice(0, INPUT_LIMITS.messageText - 1)}…` : text;
}

export const decideUndecidedClaudeTool = Effect.fn("ClaudeToolPermission.decideUndecided")(function* <E>(
  toolName: string,
  toolInput: DynamicRecord,
  askOwner: (call: UndecidedClaudeTool) => Effect.Effect<boolean, E>,
) {
  const allowed = yield* askOwner({ tool: toolName, command: claudeToolCallText(toolName, toolInput) });
  return (
    allowed ? { behavior: "allow", updatedInput: toolInput } : { behavior: "deny", message: CLAUDE_TOOL_DECLINED }
  ) satisfies PermissionResult;
});
