// @vitest-environment node
import { AGENT_PROVIDERS } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import { OUTSIDE_CHAT_TOOLS, outsideChatInstructions, outsideChatProviderSupported } from "./outside-chat";
import { outsideChatDynamicTools } from "./tool-catalog";

describe("outside chats", () => {
  it("offer only the chat tools to Codex, Claude and Ollama", () => {
    for (const provider of ["codex", "claude", "ollama"] as const) {
      const names = outsideChatDynamicTools(provider).flatMap((namespace) =>
        namespace.tools.map((tool) => `${namespace.name}.${tool.name}`),
      );
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) expect(OUTSIDE_CHAT_TOOLS.has(name.replace(/^marion\./u, ""))).toBe(true);
      expect(names.every((name) => name.startsWith("marion."))).toBe(true);
    }
  });

  it("refuse every provider that Marion Agent cannot limit", () => {
    expect(AGENT_PROVIDERS.filter(outsideChatProviderSupported)).toEqual(["codex", "claude", "ollama"]);
  });

  it("give the agent only its name, title and role", () => {
    const text = outsideChatInstructions({ name: "Keeper", title: "Helper", description: "Answers questions." });
    expect(text).toContain("You are Keeper");
    expect(text).toContain("Title: Helper");
    expect(text).toContain("Role: Answers questions.");
    expect(outsideChatInstructions({ name: "Keeper", title: " ", description: "" })).not.toContain("Title:");
  });
});
