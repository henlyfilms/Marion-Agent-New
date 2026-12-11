import { describe, expect, it } from "vite-plus/test";

import {
  MARION_CODE_MCP_TOOL_NAMES,
  resolveMarionCodeMcpSummaryAction,
  resolveMarionCodeMcpToolPresentation,
} from "./marionCodeMcpToolPresentation.ts";

describe("resolveMarionCodeMcpToolPresentation", () => {
  it("recognizes every Marion Code tool across provider prefixes and completion suffixes", () => {
    for (const tool of MARION_CODE_MCP_TOOL_NAMES) {
      const presentation = resolveMarionCodeMcpToolPresentation(tool);
      for (const prefix of [
        "mcp__marion-code__",
        "mcp__marion_code__",
        "mcp__t3code__",
        "Marion-code.",
        "t3code.",
        "marion-code-direct.",
        "mcp__marion_code_direct__",
        "marion_code/",
        "t3code:",
        "mcp_marion-code_",
        "Marion Code ",
        "marion-code · ",
      ]) {
        expect(resolveMarionCodeMcpToolPresentation(`${prefix}${tool} completed`), tool).toEqual(
          presentation,
        );
      }
      expect(resolveMarionCodeMcpToolPresentation(`mcp__another-server__${tool}`), tool).toBeNull();
    }
  });
});

describe("resolveMarionCodeMcpSummaryAction", () => {
  it("summarizes an action tool by the action each call ran", () => {
    expect(
      resolveMarionCodeMcpSummaryAction("mcp__marion-code__mc_queue", { action: "list" }),
    ).toBe("queue-list");
    expect(resolveMarionCodeMcpSummaryAction("mc_queue", { action: "edit" })).toBe("queue-edit");
    expect(resolveMarionCodeMcpSummaryAction("mc_thread_transfer", { action: "status" })).toBe(
      "thread-transfers",
    );
    expect(resolveMarionCodeMcpSummaryAction("mc_thread_configure", {})).toBe(
      "thread-configuration",
    );
    expect(resolveMarionCodeMcpSummaryAction("schedule_task", { scheduledTaskId: "task-1" })).toBe(
      "schedule-update",
    );
    expect(resolveMarionCodeMcpSummaryAction("delegate_task", { task: "x" })).toBe("delegate");
  });
});
