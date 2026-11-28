import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { FAKE_SCREENSHOT, makeFakeComputerRuntime } from "../linux-computer/fake-computer-runtime";
import type { DynamicToolCallParams } from "../protocol";
import type { ToolApprovalDecision } from "./attention-registry";
import {
  handleLinuxComputerTool,
  LINUX_COMPUTER_TOOL_DEFINITIONS,
  type LinuxComputerToolsHost,
} from "./linux-computer-tools";

const AGENT = "agent-1";

function call(tool: string, args: DynamicToolCallParams["arguments"] = {}): DynamicToolCallParams {
  return { threadId: "t", turnId: "u", callId: "c", namespace: "openbot", tool, arguments: args };
}

function setup(options: { enabled?: boolean; answer?: ToolApprovalDecision } = {}) {
  const runtime = makeFakeComputerRuntime();
  const approvals: string[] = [];
  const marks: string[] = [];
  const host: LinuxComputerToolsHost = {
    runtime,
    enabled: () => options.enabled ?? true,
    begin: (agentId) => marks.push(`begin:${agentId}`),
    end: (agentId) => marks.push(`end:${agentId}`),
  };
  const run = (params: DynamicToolCallParams, withHost: LinuxComputerToolsHost | null = host) =>
    Effect.runPromise(
      handleLinuxComputerTool(params, withHost, {
        agentId: AGENT,
        approve: (reason) =>
          Effect.sync(() => {
            approvals.push(reason);
            return options.answer ?? "accept";
          }),
        redact: (text) => text.replaceAll("sk-secret", "[redacted]"),
      }),
    );
  return { runtime, approvals, marks, run };
}

function textOf(result: { contentItems: ReadonlyArray<{ type: string; text?: string }> }): string {
  return result.contentItems.flatMap((item) => (item.type === "inputText" && item.text ? [item.text] : [])).join("\n");
}

describe("Linux computer tools", () => {
  it("lists every tool with a schema", () => {
    expect(LINUX_COMPUTER_TOOL_DEFINITIONS.map((tool) => tool.name)).toEqual([
      "computer_screenshot",
      "computer_click",
      "computer_type",
      "computer_key",
      "computer_scroll",
      "computer_drag",
      "open_browser",
      "computer_shell",
    ]);
  });

  it("refuses every tool while the owner has not turned the computer on", async () => {
    const { runtime, run } = setup({ enabled: false });
    const result = await run(call("computer_screenshot"));
    expect(result.success).toBe(false);
    expect(textOf(result)).toContain("Linux computer is off");
    expect(runtime.calls).toEqual([]);
  });

  it("refuses when this computer has no runtime", async () => {
    const { run } = setup();
    const result = await run(call("computer_screenshot"), null);
    expect(result.success).toBe(false);
    expect(textOf(result)).toContain("not available");
  });

  it("starts the computer and returns a screenshot", async () => {
    const { runtime, marks, run } = setup();
    const result = await run(call("computer_screenshot"));
    expect(result.success).toBe(true);
    expect(runtime.calls.map((entry) => entry.operation)).toEqual(["start", "screenshot"]);
    expect(result.contentItems).toContainEqual({
      type: "inputImage",
      imageUrl: `data:image/jpeg;base64,${Buffer.from(FAKE_SCREENSHOT).toString("base64")}`,
    });
    expect(marks).toEqual([`begin:${AGENT}`, `end:${AGENT}`]);
  });

  it.each([
    ["computer_click", { x: 10, y: 20 }, "click", "10,20,left,false"],
    ["computer_key", { keys: "ctrl+L" }, "key", "ctrl+l"],
    ["computer_scroll", { x: 1, y: 2, direction: "down" }, "scroll", "down,3"],
    ["computer_drag", { start_x: 1, start_y: 2, end_x: 3, end_y: 4 }, "drag", "1,2,3,4"],
    ["open_browser", { url: "https://example.com" }, "openBrowser", "https://example.com"],
  ])("runs %s and returns a new screenshot", async (tool, args, operation, detail) => {
    const { runtime, run } = setup();
    const result = await run(call(tool, args));
    expect(result.success).toBe(true);
    expect(runtime.calls.find((entry) => entry.operation === operation)?.detail).toBe(detail);
    expect(runtime.calls.at(-1)?.operation).toBe("screenshot");
    expect(result.contentItems.some((item) => item.type === "inputImage")).toBe(true);
  });

  it("types long text in 1500-character chunks", async () => {
    const { runtime, run } = setup();
    await run(call("computer_type", { text: "a".repeat(3100) }));
    expect(runtime.calls.filter((entry) => entry.operation === "type").map((entry) => entry.detail)).toEqual([
      "1500",
      "1500",
      "100",
    ]);
  });

  it.each([
    ["open_browser", { url: "file:///etc/passwd" }],
    ["open_browser", { url: "javascript:alert(1)" }],
    ["computer_shell", { command: "echo ok", timeout_seconds: 0 }],
    ["computer_shell", { command: "echo ok", timeout_seconds: 291 }],
    ["computer_shell", { command: "" }],
    ["computer_click", { x: -1, y: 2 }],
    ["computer_click", { x: 1.5, y: 2 }],
    ["computer_type", { text: "a".repeat(20_001) }],
    ["computer_key", { keys: "x".repeat(101) }],
    ["computer_scroll", { x: 1, y: 2, direction: "left" }],
    ["computer_click", { x: 1, y: 2, extra: true }],
  ])("refuses %s with %j before it touches the computer", async (tool, args) => {
    const { runtime, run } = setup();
    const result = await run(call(tool, args));
    expect(result.success).toBe(false);
    expect(runtime.calls).toEqual([]);
  });

  it("runs a shell command with the default timeout and redacts its output", async () => {
    const { runtime, approvals, run } = setup();
    runtime.shellOutput = () => ({ exitCode: 0, output: "token sk-secret\n" });
    const result = await run(call("computer_shell", { command: "echo ok" }));
    expect(approvals).toEqual([]);
    expect(runtime.calls.find((entry) => entry.operation === "shell")?.detail).toBe("120:echo ok");
    expect(JSON.parse(textOf(result))).toEqual({ exit_code: 0, output: "token [redacted]\n" });
  });

  it("asks the owner before a push inside the computer and stops on a refusal", async () => {
    const { runtime, approvals, run } = setup({ answer: "decline" });
    const result = await run(call("computer_shell", { command: "cd app && git push origin main" }));
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toContain("git push origin main");
    expect(result.success).toBe(false);
    expect(runtime.calls.some((entry) => entry.operation === "shell")).toBe(false);
  });

  it("runs an approved deploy", async () => {
    const { runtime, approvals, run } = setup({ answer: "accept" });
    const result = await run(call("computer_shell", { command: "npx vercel deploy --prod", timeout_seconds: 290 }));
    expect(approvals).toHaveLength(1);
    expect(result.success).toBe(true);
    expect(runtime.calls.find((entry) => entry.operation === "shell")?.detail).toBe("290:npx vercel deploy --prod");
  });

  it("starts a background job and names its log and exit files", async () => {
    const { run } = setup();
    const result = await run(call("computer_shell", { command: "npm run build", background: true }));
    const payload = JSON.parse(textOf(result));
    expect(payload).toMatchObject({ background: true, pid: "42" });
    expect(payload.log).toMatch(/^\/workspace\/\.jobs\/job-[a-z0-9-]+\.log$/u);
    expect(payload.exit_file).toMatch(/^\/workspace\/\.jobs\/job-[a-z0-9-]+\.exit$/u);
  });

  it("returns the Docker failure as a tool error", async () => {
    const { runtime, run } = setup();
    runtime.dockerState = "not-running";
    const result = await run(call("computer_screenshot"));
    expect(result.success).toBe(false);
    expect(textOf(result)).toContain("not-running");
  });
});
