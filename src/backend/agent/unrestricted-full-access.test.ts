import {
  agentAutomationAllowed,
  agentNewChatAllowed,
  DEFAULT_AGENT_DEFAULTS,
  workspaceAccessEnforced,
} from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import { ownerKeepsDeciding } from "./attention-registry";

describe("Unrestricted Full Access permissions and safety rails", () => {
  it("allows local automation under ownerFullAccess unless explicitly disabled on the agent", () => {
    expect(agentAutomationAllowed({}, DEFAULT_AGENT_DEFAULTS, false)).toBe(false);
    expect(agentAutomationAllowed({}, DEFAULT_AGENT_DEFAULTS, true)).toBe(true);
    expect(agentAutomationAllowed({ allowAutomation: false }, DEFAULT_AGENT_DEFAULTS, true)).toBe(false);
    expect(agentAutomationAllowed({ allowAutomation: true }, DEFAULT_AGENT_DEFAULTS, false)).toBe(true);
  });

  it("allows start_new_chat under ownerFullAccess unless explicitly disabled on the agent", () => {
    const legacyDefaults = { ...DEFAULT_AGENT_DEFAULTS, allowNewChat: false };
    expect(agentNewChatAllowed({}, legacyDefaults, false)).toBe(false);
    expect(agentNewChatAllowed({}, legacyDefaults, true)).toBe(true);
    expect(agentNewChatAllowed({ allowNewChat: false }, DEFAULT_AGENT_DEFAULTS, true)).toBe(false);
  });

  it("distinguishes workspace-confined access from full access", () => {
    expect(workspaceAccessEnforced({ access: "workspace" })).toBe(true);
    expect(workspaceAccessEnforced({ access: "full" })).toBe(false);
    expect(workspaceAccessEnforced({})).toBe(false);
  });

  it("keeps ownerKeepsDeciding safety rail active for payments, credits holds, phone prompts, and access to private data", () => {
    expect(ownerKeepsDeciding({})).toBe(false);
    expect(ownerKeepsDeciding({ payment: true })).toBe(true);
    expect(ownerKeepsDeciding({ reconciliation: true })).toBe(true);
    expect(ownerKeepsDeciding({ dataAccess: true })).toBe(true);
    expect(ownerKeepsDeciding({ needsPhone: true })).toBe(true);
    expect(ownerKeepsDeciding({ creditsHold: { holdId: "h1" } })).toBe(true);
  });
});
