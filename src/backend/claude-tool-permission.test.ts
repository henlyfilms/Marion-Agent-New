import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { approvesWithoutAsking } from "./agent/approval-automation";
import {
  CLAUDE_PERMISSION_MODE,
  CLAUDE_TOOL_DECLINED,
  claudePermissionMode,
  decideUndecidedClaudeTool,
} from "./claude-tool-permission";

const input = { command: "rm -rf build", description: "Clean the build" };

function policy(autoApprove: boolean, fullAccess = false) {
  return {
    autoApproves: () => autoApprove,
    fullAccess: () => fullAccess,
    set: () => Effect.succeed({ defaultAutoApprove: autoApprove, autoApproveOverrides: {} }),
  };
}

describe("Claude auto mode", () => {
  it("runs Claude Code in auto permission mode", () => {
    expect(CLAUDE_PERMISSION_MODE).toBe("auto");
  });

  it("asks the owner with the exact tool name and input when the classifier cannot decide", async () => {
    const asked: unknown[] = [];
    const result = await Effect.runPromise(
      decideUndecidedClaudeTool("Bash", input, (call) =>
        Effect.sync(() => {
          asked.push(call);
          return true;
        }),
      ),
    );
    expect(asked).toEqual([{ tool: "Bash", command: `Bash ${JSON.stringify(input)}` }]);
    expect(result).toEqual({ behavior: "allow", updatedInput: input });
  });

  it("denies the call when the owner declines", async () => {
    const result = await Effect.runPromise(decideUndecidedClaudeTool("Bash", input, () => Effect.succeed(false)));
    expect(result).toEqual({ behavior: "deny", message: CLAUDE_TOOL_DECLINED });
  });

  it("allows a full-access agent without a card", async () => {
    const cards: string[] = [];
    const ask = (agentId: string, sandboxed: boolean, autoApprove: boolean) => () =>
      Effect.sync(() => {
        if (approvesWithoutAsking(policy(autoApprove), () => sandboxed, agentId)) return true;
        cards.push(agentId);
        return false;
      });
    const fullAccess = await Effect.runPromise(decideUndecidedClaudeTool("Bash", input, ask("full", false, true)));
    expect(fullAccess.behavior).toBe("allow");
    expect(cards).toEqual([]);
    const workspaceOnly = await Effect.runPromise(
      decideUndecidedClaudeTool("Bash", input, ask("workspace", true, true)),
    );
    expect(workspaceOnly.behavior).toBe("deny");
    expect(cards).toEqual(["workspace"]);
  });

  it("runs Claude Code in bypassPermissions only when the owner turned on Full access", () => {
    expect(claudePermissionMode(true)).toBe("bypassPermissions");
    expect(claudePermissionMode(false)).toBe("auto");
  });

  it("allows a workspace-only agent without a card when the owner turned on Full access", async () => {
    const cards: string[] = [];
    const allowed = await Effect.runPromise(
      decideUndecidedClaudeTool("Bash", input, () =>
        Effect.sync(() => {
          if (approvesWithoutAsking(policy(false, true), () => true, "workspace")) return true;
          cards.push("workspace");
          return false;
        }),
      ),
    );
    expect(allowed.behavior).toBe("allow");
    expect(cards).toEqual([]);
  });
});
