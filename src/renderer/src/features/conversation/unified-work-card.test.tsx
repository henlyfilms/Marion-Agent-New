import type { AgentProviderId } from "@marion/contracts/agent-providers";
import type { ConversationWorkRun, ConversationWorkRunUsage } from "@marion/contracts/ipc";
import type { AgentProfile } from "@marion/ui/data";
import { AgentActivityIndicator } from "@marion/ui/features/conversation/AgentActivity";
import { type AgentStep, AgentStepsDisclosure } from "@marion/ui/features/conversation/AgentSteps";
import { WorkRunCard } from "@marion/ui/features/conversation/WorkRunCard";
import { render, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal, flush } from "solid-js";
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
    it(`shows a completed ${provider.name} turn with active context and no live account value`, () => {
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
      const meters = header.getByLabelText(/^Run total, cumulative:/);
      expect(meters.getAttribute("aria-label")).toContain("Active context now: 72,300 of 1,000,000 tokens");
      expect(meters.getAttribute("aria-label")).not.toContain("5-hour");
      expect(header.queryByText("7%")).toBeNull();
      expect(header.getByRole("button", { name: /2 steps/ }).getAttribute("aria-expanded")).toBe("false");
    });

    it(`shows a running ${provider.name} turn with a Working timer and the account 5-hour window`, () => {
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
      expect(header.getByTitle(new RegExp(`^Bob · ${provider.name} · `))).toBeTruthy();
      expect(header.getByText("Reporter")).toBeTruthy();
      expect(header.getByText(/^Working · 2m 5\ds$/)).toBeTruthy();
      expect(
        header.getByLabelText(/Account 5-hour window now: 7% used by all work, not by this run alone/),
      ).toBeTruthy();
      expect(header.getByText("5h acct")).toBeTruthy();
    });
  }

  it("shows a finished ask_coder run on the same card without the live account 5-hour value", () => {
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
    expect(header.getByLabelText(/^Run total, cumulative:/)).toBeTruthy();
    expect(header.queryByLabelText(/5-hour/)).toBeNull();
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

describe("live work card continuity", () => {
  it("renders one Reporter work card for a step-free local turn without plan quota", async () => {
    render(() => (
      <AgentActivityIndicator
        agent={agent("claude", "claude-opus-5-5")}
        label="Thinking it through…"
        detail="Loading up the model…"
        since={Date.now() - 4_000}
        startedAt={Date.now() - 4_000}
        runtime={{
          provider: "opencode",
          model: "ollama/qwen3.5:9b",
          reasoningEffort: "medium",
          providerName: "Ollama",
          modelLabel: "qwen3.5:9b",
          customEndpoint: true,
        }}
        steps={[]}
      />
    ));
    const card = await screen.findByRole("region", { name: "Reporter: Current activity" });
    const header = within(card);
    expect(header.getByTitle("Loading up the model…")).toBeTruthy();
    expect(header.getByText("Reporter")).toBeTruthy();
    expect(header.getByText("Bob")).toBeTruthy();
    expect(header.getByTitle("Bob · Ollama · qwen3.5:9b · Medium")).toBeTruthy();
    expect(header.queryByLabelText(/5-hour session usage/)).toBeNull();
    expect(header.queryByRole("button", { name: /steps/i })).toBeNull();
  });

  it("labels Builder runs with the role and keeps the provider logo as the only mark", () => {
    const run: ConversationWorkRun = {
      id: "run-builder",
      kind: "coder",
      provider: "claude",
      title: "Fix the login redirect",
      status: "running",
      startedAt: new Date(Date.now() - 5_000).toISOString(),
      endedAt: null,
      model: "claude-opus-5-5",
      effort: "medium",
      url: null,
      folder: null,
      error: null,
      steps: [],
    };
    render(() => <WorkRunCard run={run} />);
    const card = screen.getByRole("region", { name: /^Builder: / });
    expect(within(card).getByText("Builder")).toBeTruthy();
    expect(within(card).getByText("Local")).toBeTruthy();
    expect(within(card).queryByText("Reporter")).toBeNull();
  });

  it("keeps the same card and the user's expansion choice through a rapid streaming replay", async () => {
    const [steps, setSteps] = createSignal<AgentStep[]>([]);
    const [detail, setDetail] = createSignal<string | null>(null);
    const startedAt = Date.now();
    render(() => (
      <AgentActivityIndicator
        agent={agent("claude", "claude-opus-5-5")}
        label="Working on it…"
        detail={detail()}
        since={startedAt}
        startedAt={startedAt}
        runtime={{ provider: "claude", model: "claude-opus-5-5", reasoningEffort: "medium" }}
        steps={steps()}
      />
    ));
    const card = await screen.findByRole("region", { name: "Reporter: Current activity" });
    const replay: AgentStep[] = [];
    let toggled = false;
    for (let update = 0; update < 240; update += 1) {
      if (update % 12 === 0) replay.push({ id: `step-${update}`, kind: "progress", text: `Reading file ${update}` });
      setSteps([...replay]);
      setDetail(update % 3 === 0 ? null : `Reading file ${update}`);
      flush();
      expect(screen.getByRole("region", { name: "Reporter: Current activity" })).toBe(card);
      if (!toggled) {
        within(card).getByRole("button", { name: "Show steps" }).click();
        flush();
        toggled = true;
      }
      expect(within(card).getByRole("button", { name: "Hide steps" }).getAttribute("aria-expanded")).toBe("true");
    }
    expect(within(card).getByTitle("Reading file 239")).toBeTruthy();
    expect(within(card).getAllByRole("listitem")).toHaveLength(20);
  });
});

const TRACE = {
  spans: () => [
    { id: "turn", parentId: null, name: "Bob", kind: "model" as const, start: 0, end: 4_000 },
    { id: "read", parentId: "turn", name: "read", kind: "tool" as const, start: 100, end: 900 },
  ],
  keyboard: "mac" as const,
};

function builderRun(id: string): ConversationWorkRun {
  return {
    id,
    kind: "coder",
    provider: "codex",
    title: "Fix the build",
    status: "running",
    startedAt: new Date(Date.now() - 5_000).toISOString(),
    endedAt: null,
    model: null,
    effort: null,
    url: null,
    folder: null,
    error: null,
    steps: [],
  };
}

function headerAvatar(): HTMLElement {
  const avatar = cardHeader().querySelector(".work-run-avatar");
  if (!(avatar instanceof HTMLElement)) throw new Error("The work card has no avatar.");
  return avatar;
}

describe("work card trace", () => {
  it("opens the trace from the Reporter avatar and from the trace button, and the heading still expands", async () => {
    render(() => (
      <AgentStepsDisclosure
        steps={STEPS}
        defaultOpen={false}
        reporter={agent("antigravity", "gemini-4-neon")}
        trace={TRACE}
        facts={{ durationMs: 4_000, failed: 0, runtime: { provider: "antigravity", model: "gemini-4-neon" } }}
      />
    ));
    const card = within(cardHeader());
    expect(card.getByRole("button", { name: "Trace" }).getAttribute("aria-haspopup")).toBe("dialog");
    const toggle = card.getByRole("button", { name: /2 steps/ });
    toggle.click();
    await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
    headerAvatar().click();
    await screen.findByRole("dialog", { name: "Trace" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
  });

  it("opens the trace from the live card mark", async () => {
    render(() => (
      <AgentActivityIndicator
        agent={agent("claude", "claude-opus-5-5")}
        label="Working on it…"
        since={Date.now() - 5_000}
        steps={STEPS}
        trace={TRACE}
      />
    ));
    expect(screen.queryByRole("dialog")).toBeNull();
    headerAvatar().click();
    await screen.findByRole("dialog", { name: "Trace" });
  });

  it("opens the trace from the Builder provider logo without a second tab stop", async () => {
    render(() => <WorkRunCard run={builderRun("run-trace")} trace={TRACE} />);
    const traceButtons = within(cardHeader()).getAllByRole("button", { name: "Trace" });
    expect(traceButtons).toHaveLength(2);
    expect(traceButtons.filter((button) => button.tabIndex >= 0)).toHaveLength(1);
    traceButtons.find((button) => button.tabIndex < 0)?.click();
    await screen.findByRole("dialog", { name: "Trace" });
  });

  it("keeps the provider logo static when there is no trace", () => {
    render(() => <WorkRunCard run={builderRun("run-plain")} />);
    expect(within(cardHeader()).queryByRole("button")).toBeNull();
  });
});
