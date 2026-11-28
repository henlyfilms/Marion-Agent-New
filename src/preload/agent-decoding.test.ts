import type { AgentModelOption } from "@openbot/contracts/ipc";
import { describe, expect, it } from "vitest";
import { decodeAgent, decodeAgentStatusFromMain, decodeQuitShortcutHint } from "./agent-decoding";

const proModel = {
  provider: "antigravity",
  id: "gemini-4-argon",
  name: "Gemini 4 Argon",
  description: "Gemini model discovered from the local CLI.",
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: ["medium"],
} satisfies AgentModelOption;

function statusWithAccountModels(models: unknown) {
  return {
    phase: "ready",
    cliVersion: null,
    auth: { kind: "unknown" },
    capabilities: { chat: "ready", browser: "ready", computerUse: "ready" },
    message: null,
    fullAccess: true,
    providers: [
      {
        id: "antigravity",
        state: "available",
        version: "1.4.5",
        message: null,
        accounts: [
          { id: "default", label: null, email: null, state: "connected", message: null },
          { id: "a0123456789abcdef", label: null, email: null, state: "connected", message: null, models },
        ],
      },
    ],
  };
}

describe("decodeAgentStatusFromMain", () => {
  it("keeps the models of an account after the first", () => {
    const status = statusWithAccountModels([proModel]);

    expect(decodeAgentStatusFromMain(status).providers?.[0]?.accounts?.[1]?.models).toEqual([proModel]);
  });

  it("refuses an account whose model list is not valid", () => {
    for (const models of [proModel, [{ ...proModel, id: "gemini 4" }], [{ ...proModel, provider: "unknown" }]]) {
      expect(() => decodeAgentStatusFromMain(statusWithAccountModels(models))).toThrow(
        "Invalid agent status response.",
      );
    }
  });
});

describe("decodeQuitShortcutHint", () => {
  it("keeps the hidden hint and the hint with no agents apart", () => {
    expect(decodeQuitShortcutHint(null)).toBeNull();
    expect(decodeQuitShortcutHint([])).toEqual([]);
  });

  it("refuses a value that is not an agent list", () => {
    for (const value of [undefined, {}, [{ id: 1 }]]) {
      expect(() => decodeQuitShortcutHint(value)).toThrow("Invalid agent list response.");
    }
  });
});

const followingAgent = {
  id: "agent-0f8fad5b-d9cb-469f-a165-70867728950e",
  name: "Scout",
  title: "",
  description: "",
  notifications: true,
  provider: "codex",
  model: "gpt-6.2-sol",
  reasoningEffort: "medium",
  followsDefaultModel: true,
  followsDefaultEffort: true,
  threadId: null,
  workspacePath: "/Users/owner/Marion/Agents/scout",
  preview: "No messages yet",
  updatedAt: null,
  avatarSeed: "scout",
  avatarHue: null,
  avatarUrl: null,
};

describe("decodeAgent", () => {
  it("keeps the default model and effort choices", () => {
    expect(decodeAgent(followingAgent)).toEqual(followingAgent);
  });

  it("rejects a default model choice that is not a boolean", () => {
    expect(() => decodeAgent({ ...followingAgent, followsDefaultModel: "yes" })).toThrow("Invalid agent response.");
  });

  it("rejects a default effort choice that is not a boolean", () => {
    expect(() => decodeAgent({ ...followingAgent, followsDefaultEffort: 1 })).toThrow("Invalid agent response.");
  });

  it("keeps the executive flag", () => {
    expect(decodeAgent({ ...followingAgent, executive: true })).toEqual({ ...followingAgent, executive: true });
  });

  it("rejects an executive flag that is not a boolean", () => {
    expect(() => decodeAgent({ ...followingAgent, executive: "yes" })).toThrow("Invalid agent response.");
  });
});
