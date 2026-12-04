import { describe, expect, it } from "vitest";
import { HEADLESS_SUBAGENT_RULE, unfinishedSubagentLines, unfinishedSubagents } from "./coder-subagent-guard";

interface SubagentInput {
  description?: string;
  subagent_type?: string;
  run_in_background?: boolean;
  command?: string;
}

function launch(id: string, input: SubagentInput, name = "Task") {
  return { type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } };
}

function result(id: string) {
  return { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id }] } };
}

describe("headless coder subagent guard", () => {
  it("tells the coder to wait for subagents and not to start background work", () => {
    expect(HEADLESS_SUBAGENT_RULE).toMatch(/wait for each one to finish/u);
    expect(HEADLESS_SUBAGENT_RULE).toMatch(/Do not start background subagents/u);
  });

  it("reports nothing when every subagent returned before the coder exited", () => {
    const lines = [launch("a", { description: "Read the code" }), result("a")];
    expect(unfinishedSubagents("claude", lines)).toEqual([]);
    expect(unfinishedSubagentLines([])).toEqual([]);
  });

  it("reports a subagent that had no result when the coder exited", () => {
    const lines = [
      launch("a", { description: "Read the code" }),
      launch("b", { subagent_type: "general-purpose" }, "Agent"),
      result("a"),
    ];
    expect(unfinishedSubagents("claude", lines)).toEqual([{ id: "b", label: "general-purpose", state: "running" }]);
  });

  it("reports a background subagent as unconfirmed even after its launch result", () => {
    const lines = [launch("a", { description: "Run the suite", run_in_background: true }), result("a")];
    const unfinished = unfinishedSubagents("claude", lines);
    expect(unfinished).toEqual([{ id: "a", label: "Run the suite", state: "background" }]);
    const text = unfinishedSubagentLines(unfinished);
    expect(text[0]).toMatch(/^Subagents: 1 did not finish/u);
    expect(text[1]).toBe("- Run the suite (started in the background; Marion Agent cannot confirm that it finished)");
  });

  it("ignores other tools, malformed lines and providers without subagent events", () => {
    const lines = [launch("x", { command: "ls" }, "Bash"), null, "text", { type: "assistant", message: {} }];
    expect(unfinishedSubagents("claude", lines)).toEqual([]);
    expect(unfinishedSubagents("codex", [launch("a", { description: "x" })])).toEqual([]);
  });
});
