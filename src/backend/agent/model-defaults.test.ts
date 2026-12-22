import {
  applyModelDefaultsChange,
  DEFAULT_MODEL_DEFAULTS,
  decodeModelDefaults,
  type ModelDefaults,
  resolveAgentRuntime,
} from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";

const ownedAgent = { provider: "claude", model: "claude-fable-5", reasoningEffort: "high" } as const;

describe("resolveAgentRuntime", () => {
  it("keeps the stored provider, model and effort of an old agent as its override", () => {
    expect(resolveAgentRuntime(ownedAgent, DEFAULT_MODEL_DEFAULTS)).toEqual({
      provider: "claude",
      model: "claude-fable-5",
      effort: "high",
      source: "agent_override",
      followsDefaultModel: false,
    });
  });

  it("gives a new agent the default provider and model at Medium", () => {
    const created = { ...ownedAgent, followsDefaultModel: true, followsDefaultEffort: true };
    expect(resolveAgentRuntime(created, DEFAULT_MODEL_DEFAULTS)).toEqual({
      provider: "codex",
      model: "gpt-6.3-astra",
      effort: "medium",
      source: "provider_default",
      followsDefaultModel: true,
    });
  });

  it("lets an effort override win over the provider default", () => {
    const agent = { ...ownedAgent, followsDefaultModel: true, reasoningEffort: "xhigh" } as const;
    expect(resolveAgentRuntime(agent, DEFAULT_MODEL_DEFAULTS)).toMatchObject({
      provider: "codex",
      model: "gpt-6.3-astra",
      effort: "xhigh",
      source: "agent_override",
    });
  });

  it("uses the default effort of the agent's own provider when the override is cleared", () => {
    const defaults = applyModelDefaultsChange(DEFAULT_MODEL_DEFAULTS, { providers: { claude: { effort: "low" } } });
    expect(resolveAgentRuntime({ ...ownedAgent, followsDefaultEffort: true }, defaults)).toMatchObject({
      provider: "claude",
      model: "claude-fable-5",
      effort: "low",
      source: "provider_default",
    });
  });

  it("follows a change of the default provider", () => {
    const defaults: ModelDefaults = applyModelDefaultsChange(DEFAULT_MODEL_DEFAULTS, { provider: "antigravity" });
    expect(resolveAgentRuntime({ ...ownedAgent, followsDefaultModel: true }, defaults)).toMatchObject({
      provider: "antigravity",
      model: "gemini-4-neon",
      effort: "high",
    });
  });
});

describe("model defaults file", () => {
  it("starts with Codex and the owner's models at Medium", () => {
    expect(DEFAULT_MODEL_DEFAULTS).toEqual({
      provider: "codex",
      providers: {
        codex: { model: "gpt-6.3-astra", effort: "medium" },
        antigravity: { model: "gemini-4-neon", effort: "medium" },
        claude: { model: "claude-opus-5-6", effort: "medium" },
      },
      quotaFallback: true,
    });
  });

  it("fills missing or invalid values from the built-in defaults", () => {
    expect(
      decodeModelDefaults({
        provider: "grok",
        providers: { claude: { model: "claude-sonnet-5-5", effort: "huge" } },
        quotaFallback: false,
      }),
    ).toEqual({
      ...DEFAULT_MODEL_DEFAULTS,
      providers: { ...DEFAULT_MODEL_DEFAULTS.providers, claude: { model: "claude-sonnet-5-5", effort: "medium" } },
      quotaFallback: false,
    });
  });
});
