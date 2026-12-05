import { describe, expect, it } from "vitest";
import type { CoderProvider } from "./coder-relay-rules";
import {
  HEADLESS_CHILD_REPORTING,
  HEADLESS_SUBAGENT_RULE,
  headlessCodexArgs,
  headlessGeminiPrompt,
  unfinishedSubagentLines,
  unfinishedSubagents,
} from "./coder-subagent-guard";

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

interface CodexCollabItem {
  tool: string;
  receiver_thread_ids: string[];
  prompt?: string;
  status: "in_progress" | "completed" | "failed";
  agents_states?: { [agent: string]: { status: string; message?: string } };
}

function codexCollab(event: "item.started" | "item.completed", id: string, item: CodexCollabItem) {
  return { type: event, item: { id, type: "collab_tool_call", sender_thread_id: "root", ...item } };
}

function codexCommand(event: "item.started" | "item.completed", id: string, command: string) {
  return { type: event, item: { id, type: "command_execution", command, status: "in_progress" } };
}

const geminiResult = {
  session_id: "g-1",
  response: "Done.",
  stats: {
    models: { "gemini-4-neon": { tokens: { prompt: 10, candidates: 2, total: 12 } } },
    tools: { totalCalls: 1, byName: { codebase_investigator: { count: 1, success: 1, fail: 0 } } },
  },
};

const PROVIDERS: readonly CoderProvider[] = ["claude", "codex", "gemini"];

describe("headless coder subagent guard", () => {
  it("tells the coder to wait for subagents and not to start background work", () => {
    expect(HEADLESS_SUBAGENT_RULE).toMatch(/wait for each one to finish/u);
    expect(HEADLESS_SUBAGENT_RULE).toMatch(/Do not start background subagents/u);
  });

  it("covers every provider with a known way to report child work", () => {
    expect(Object.keys(HEADLESS_CHILD_REPORTING).toSorted()).toEqual([...PROVIDERS].toSorted());
    expect(HEADLESS_CHILD_REPORTING).toEqual({
      claude: "stream-events",
      codex: "stream-events",
      gemini: "synchronous-result",
    });
  });

  it("gives the Codex and Gemini runs the same foreground rule as Claude", () => {
    const [flag, value] = headlessCodexArgs();
    expect(flag).toBe("-c");
    expect(value).toBe(`developer_instructions=${JSON.stringify(HEADLESS_SUBAGENT_RULE)}`);
    expect(headlessGeminiPrompt("Fix the bug")).toBe(`${HEADLESS_SUBAGENT_RULE}\n\nFix the bug`);
  });

  describe("claude", () => {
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

    it("ignores other tools and malformed lines", () => {
      const lines = [launch("x", { command: "ls" }, "Bash"), null, "text", { type: "assistant", message: {} }];
      expect(unfinishedSubagents("claude", lines)).toEqual([]);
    });
  });

  describe("codex", () => {
    it("reports nothing when the coder waited for each spawned agent", () => {
      const lines = [
        codexCollab("item.started", "c1", {
          tool: "spawn_agent",
          receiver_thread_ids: [],
          prompt: "Write tests",
          status: "in_progress",
        }),
        codexCollab("item.completed", "c1", {
          tool: "spawn_agent",
          receiver_thread_ids: ["child-1"],
          prompt: "Write tests\nfor the parser",
          status: "completed",
          agents_states: { "child-1": { status: "running" } },
        }),
        codexCollab("item.completed", "c2", {
          tool: "wait",
          receiver_thread_ids: ["child-1"],
          status: "completed",
          agents_states: { "child-1": { status: "completed", message: "Added 3 tests." } },
        }),
        codexCommand("item.started", "cmd-1", "bun test"),
        codexCommand("item.completed", "cmd-1", "bun test"),
        { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
      ];
      expect(unfinishedSubagents("codex", lines)).toEqual([]);
    });

    it("reports a spawned agent that still ran and a shell task that never ended when exec exited", () => {
      const lines = [
        codexCollab("item.completed", "c1", {
          tool: "spawn_agent",
          receiver_thread_ids: ["child-1"],
          prompt: "Update the docs",
          status: "completed",
          agents_states: { "child-1": { status: "pending_init" } },
        }),
        codexCollab("item.completed", "c2", {
          tool: "spawn_agent",
          receiver_thread_ids: ["child-2"],
          prompt: "Lint",
          status: "completed",
          agents_states: { "child-2": { status: "running" } },
        }),
        codexCollab("item.completed", "c3", {
          tool: "close_agent",
          receiver_thread_ids: ["child-2"],
          status: "completed",
          agents_states: { "child-2": { status: "shutdown" } },
        }),
        codexCommand("item.started", "cmd-1", "bun run dev"),
        { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
      ];
      const unfinished = unfinishedSubagents("codex", lines);
      expect(unfinished).toEqual([
        { id: "child-1", label: "Update the docs", state: "running" },
        { id: "cmd-1", label: "bun run dev", state: "running" },
      ]);
      expect(unfinishedSubagentLines(unfinished)[0]).toMatch(/^Subagents: 2 did not finish/u);
    });

    it("does not report an agent that failed to spawn or errored", () => {
      const lines = [
        codexCollab("item.completed", "c1", {
          tool: "spawn_agent",
          receiver_thread_ids: ["child-1"],
          status: "failed",
        }),
        codexCollab("item.completed", "c2", {
          tool: "spawn_agent",
          receiver_thread_ids: ["child-2"],
          status: "completed",
          agents_states: { "child-2": { status: "errored" } },
        }),
      ];
      expect(unfinishedSubagents("codex", lines)).toEqual([]);
    });

    it("ignores Claude events and malformed lines", () => {
      expect(unfinishedSubagents("codex", [launch("a", { description: "x" }), null, { type: "item.started" }])).toEqual(
        [],
      );
    });
  });

  describe("gemini", () => {
    it("treats the one final JSON result as proof that every subagent call returned", () => {
      expect(HEADLESS_CHILD_REPORTING.gemini).toBe("synchronous-result");
      expect(unfinishedSubagents("gemini", [geminiResult])).toEqual([]);
    });

    it("does not read Claude or Codex child events as Gemini work", () => {
      const foreign = [
        launch("a", { description: "x" }),
        codexCollab("item.completed", "c1", { tool: "spawn_agent", receiver_thread_ids: ["x"], status: "completed" }),
      ];
      expect(unfinishedSubagents("gemini", foreign)).toEqual([]);
    });
  });
});
