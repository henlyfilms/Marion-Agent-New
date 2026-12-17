import type { CanUseTool, Options, PermissionMode, PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import { sourceText } from "@marion/i18n/source";
import { OUTSIDE_CHAT_TOOLS } from "./agent/outside-chat";

const OUTSIDE_CHAT_TOOL_PREFIX = "mcp__marion__";

export const CLAUDE_OUTSIDE_CHAT_PERMISSION_MODE = "default" satisfies PermissionMode;

export function claudeOutsideChatTool(toolName: string): boolean {
  return (
    toolName.startsWith(OUTSIDE_CHAT_TOOL_PREFIX) &&
    OUTSIDE_CHAT_TOOLS.has(toolName.slice(OUTSIDE_CHAT_TOOL_PREFIX.length))
  );
}

export function claudeOutsideChatPermission(toolName: string, input: Parameters<CanUseTool>[1]): PermissionResult {
  return claudeOutsideChatTool(toolName)
    ? { behavior: "allow", updatedInput: input }
    : { behavior: "deny", message: sourceText("error.agent.outsideChatTool") };
}

export function claudeOutsideChatHooks(): NonNullable<Options["hooks"]> {
  return {
    PreToolUse: [
      {
        hooks: [
          async (input) => {
            if (input.hook_event_name !== "PreToolUse" || claudeOutsideChatTool(input.tool_name)) return {};
            return {
              hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "deny",
                permissionDecisionReason: sourceText("error.agent.outsideChatTool"),
              },
            };
          },
        ],
      },
    ],
  };
}
