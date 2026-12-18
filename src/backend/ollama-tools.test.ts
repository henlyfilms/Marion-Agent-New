import { describe, expect, it } from "vitest";
import { ollamaToolCall, ollamaToolSet } from "./ollama-tools";

const object = { type: "object" as const };

const tools = ollamaToolSet([
  {
    type: "namespace",
    name: "marion",
    tools: [
      {
        type: "function",
        name: "send_message",
        description: "Send a message.",
        inputSchema: {
          type: "object",
          properties: {
            recipientAgentIds: { type: "array", items: { type: "string" } },
            text: { type: "string" },
            replyToMessageId: { type: "string" },
            expectsReply: { type: "boolean" },
            limit: { type: "integer" },
            details: { type: "object" },
          },
        },
      },
      { type: "function", name: "search", description: "Search Marion.", inputSchema: object },
    ],
  },
  {
    type: "namespace",
    name: "github",
    tools: [{ type: "function", name: "search", description: "Search GitHub.", inputSchema: object }],
  },
]);

describe("Ollama tools", () => {
  it("finds a tool by the full name that the instructions use", () => {
    for (const name of [
      "send_message",
      "marion.send_message",
      "marion_send_message",
      "marion__send_message",
      "mcp__marion__send_message",
      "functions.marion.send_message",
    ])
      expect(ollamaToolCall(tools, name, {}).target, name).toMatchObject({ namespace: "marion", tool: "send_message" });
  });

  it("keeps two tools with one name apart and refuses a name that no tool has", () => {
    expect(ollamaToolCall(tools, "github.search", {}).target).toMatchObject({ namespace: "github" });
    expect(ollamaToolCall(tools, "marion.search", {}).target).toMatchObject({ namespace: "marion" });
    expect(ollamaToolCall(tools, "search", {}).target).toBeUndefined();
    expect(ollamaToolCall(tools, "other.send_message", {}).target).toBeUndefined();
    expect(ollamaToolCall(tools, "marion.delete_agent", {}).target).toBeUndefined();
  });

  it("reads values that a small model writes as text", () => {
    expect(
      ollamaToolCall(tools, "marion.send_message", {
        recipientAgentIds: '["agent-1"]',
        text: "[1, 2]",
        expectsReply: "false",
        limit: "3",
        details: '{"a":1}',
      }).args,
    ).toEqual({ recipientAgentIds: ["agent-1"], text: "[1, 2]", expectsReply: false, limit: 3, details: { a: 1 } });
  });

  it("leaves a value alone when it does not have the type that the tool wants", () => {
    const args = { recipientAgentIds: "agent-1", expectsReply: "no", limit: "3.5", details: "[]", unknown: "true" };
    expect(ollamaToolCall(tools, "send_message", args).args).toEqual(args);
    expect(ollamaToolCall(tools, "send_message", '{"text":"ok"}').args).toEqual({ text: "ok" });
  });
});
