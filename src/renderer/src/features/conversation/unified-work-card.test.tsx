import type { AgentProviderId } from "@marion/contracts/agent-providers";
import type { ConversationWorkRun, ConversationWorkRunUsage } from "@marion/contracts/ipc";
import type { AgentProfile } from "@marion/ui/data";
import { AgentActivityIndicator } from "@marion/ui/features/conversation/AgentActivity";
import { type AgentStep, AgentStepsDisclosure } from "@marion/ui/features/conversation/AgentSteps";
import { WorkRunCard } from "@marion/ui/features/conversation/WorkRunCard";
import { render, screen, waitFor, within } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";

const STEPS: AgentStep[] = [
  { id: "s1", kind: "progress", text: "Read the repository" },
  { id: "s2", kind: "thinking", text: "Compare the branches" },
];

const PLAN = { usedPercent: 7, resetsAt: 1_800_000_000_000 };
const CONTEXT = { used: 72_300, window: 1_000_000 };

const USAGE: ConversationWorkRunUsage = {
  tokens: { input: 50_000, cached: 3_800_000, cacheWrite: 0, output: 50_000, reasoning: 0 },
  costUsd: null,
  contextTokens: 72_300,
  taskPercent: 20,
  taskBasis: "tokens",
  sessions: 1,
  limit: null,
};

const PROVIDERS: readonly { id: AgentProviderId; name: string; model: string }[] = [
  { id: "antigravity", name: "Gemini", model: "gemini-4-neon" },
  { id: "claude", name: "Claude", model: "claude-opus-5-5" },
  { id: "codex", name: "ChatGPT", model: "gpt-6.2-sol" },
  { id: "pi", name: "Pi", model: "pi-default" },
];

function agent(provider: AgentProviderId, model: string): AgentProfile {
  return {
    id: `agent-${provider}`,
    name: "Bob",
    title: "Builder",
    description: "",
    notifications: false,
    provider,
    model,
    reasoningEffort: "medium",
    threadId: null,
    avatarSeed: "bob",
    avatarHue: null,
    avatarUrl: null,
    time: "",
    preview: "",
  };
}

function cardHeader(): HTMLElement {
  const header = document.querySelector("header");
  if (!(header instanceof HTMLElement)) throw new Error("The work card has no header.");
  return header;
}

describe("unified work card", () => {
  for (const provider of PROVIDERS) {
    it(`shows a completed ${provider.name} turn with 5-hour usage and active context`, () => {
      render(() => (
        <AgentStepsDisclosure
          steps={STEPS}
          defaultOpen={false}
          facts={{
            durationMs: 91_000,
            failed: 0,
            runtime: { provider: provider.id, model: provider.model, effort: "medium" },
          }}
          context={CONTEXT}
          usage={USAGE}
          plan={PLAN}
        />
      ));
      const header = within(cardHeader());
      expect(header.getByText("2 steps")).toBeTruthy();
      expect(header.getByTitle(new RegExp(`^${provider.name} · `))).toBeTruthy();
      expect(header.getByText(/^Done · /)).toBeTruthy();
      const meters = header.getByLabelText(/5-hour session usage: 7%/);
      expect(meters.getAttribute("aria-label")).toContain("Context: 72,300 of 1,000,000 tokens");
      expect(header.getByRole("button", { name: /2 steps/ }).getAttribute("aria-expanded")).toBe("false");
    });

    it(`shows a running ${provider.name} turn with a Working timer and 5-hour usage`, () => {
      render(() => (
        <AgentActivityIndicator
          agent={agent(provider.id, provider.model)}
          label="Working on it…"
          since={Date.now() - 171_000}
          steps={STEPS}
          context={CONTEXT}
          usage={USAGE}
          plan={PLAN}
        />
      ));
      const header = within(cardHeader());
      expect(header.getByTitle(new RegExp(`^${provider.name} · `))).toBeTruthy();
      expect(header.getByText(/^Working · 2m 5\ds$/)).toBeTruthy();
      expect(header.getByLabelText(/5-hour session usage: 7%/)).toBeTruthy();
    });
  }

  it("shows ask_coder runs on the same card with the session 5-hour usage", () => {
    const run: ConversationWorkRun = {
      id: "run-1",
      kind: "coder",
      provider: "codex",
      title: "Fix the build",
      status: "completed",
      startedAt: "2026-12-03T10:00:00.000Z",
      endedAt: "2026-12-03T10:01:31.000Z",
      model: null,
      effort: null,
      url: null,
      folder: null,
      error: null,
      steps: [{ id: "w1", kind: "finish", detail: "" }],
      usage: USAGE,
      context: CONTEXT,
    };
    render(() => <WorkRunCard run={run} session={PLAN} showFiveHourPercent />);
    const header = within(cardHeader());
    expect(header.getByText("Fix the build")).toBeTruthy();
    expect(header.getByText("Done · 1m 31s")).toBeTruthy();
    expect(header.getByLabelText(/5-hour session usage: 7%/)).toBeTruthy();
    expect(screen.getByText("Finished")).toBeTruthy();
  });

  it("keeps step content mounted after the first open so the card can close smoothly", async () => {
    render(() => <AgentStepsDisclosure steps={STEPS} defaultOpen={false} />);
    const toggle = screen.getByRole("button", { name: /2 steps/ });
    expect(screen.queryByText("Read the repository")).toBeNull();
    toggle.click();
    await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
    expect(screen.getByText("Read the repository")).toBeTruthy();
    toggle.click();
    await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("false"));
    expect(screen.getByText("Read the repository")).toBeTruthy();
  });
});
