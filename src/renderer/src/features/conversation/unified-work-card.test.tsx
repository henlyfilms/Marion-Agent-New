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

function activityStatus(): string | null {
  return screen.getByRole("status").getAttribute("aria-label");
}

function expectNoWorkCard(): void {
  expect(screen.queryByRole("region", { name: /^(Builder|Reporter|Builder \+ Reporter): / })).toBeNull();
  expect(screen.queryByRole("button", { name: /steps/i })).toBeNull();
  expect(screen.queryByText("Reporter")).toBeNull();
  expect(screen.queryByText("Builder + Reporter")).toBeNull();
  expect(screen.queryByLabelText(/5-hour/)).toBeNull();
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

    it(`shows a running ${provider.name} Reporter turn as one plain chat line without a work card`, () => {
      render(() => (
        <AgentActivityIndicator
          agent={agent(provider.id, provider.model)}
          label="Working on it…"
          detail="Reading the repository"
          since={Date.now() - 171_000}
        />
      ));
      expectNoWorkCard();
      expect(activityStatus()).toBe("Bob is working: Reading the repository");
      expect(screen.getByText(/^2m 5\ds$/)).toBeTruthy();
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
  it("shows the waiting provider in plain words while a Reporter turn waits", () => {
    render(() => (
      <AgentActivityIndicator
        agent={agent("claude", "claude-opus-5-5")}
        label="Thinking it through…"
        waitingFor="Claude"
        since={Date.now() - 4_000}
      />
    ));
    expectNoWorkCard();
    expect(activityStatus()).toBe("Bob is waiting for Claude");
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

  it("keeps one plain status line through a rapid streaming replay", () => {
    const [detail, setDetail] = createSignal<string | null>(null);
    render(() => (
      <AgentActivityIndicator
        agent={agent("claude", "claude-opus-5-5")}
        label="Working on it…"
        detail={detail()}
        since={Date.now()}
      />
    ));
    const status = screen.getByRole("status");
    for (let update = 0; update < 240; update += 1) {
      setDetail(update % 3 === 0 ? null : `Reading file ${update}`);
      flush();
      expect(screen.getByRole("status")).toBe(status);
    }
    expect(activityStatus()).toBe("Bob is working: Reading file 239");
    expectNoWorkCard();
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
        owner={agent("antigravity", "gemini-4-neon")}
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

const ACTIVITY: NonNullable<ConversationWorkRun["activity"]> = [
  { id: "note-1", kind: "note", detail: "I will check the build first.", status: "done" },
  { id: "tool-a", kind: "command", detail: "Run the tests", status: "failed" },
  { id: "tool-b", kind: "read", detail: "src/main.ts", status: "done" },
  { id: "tool-c", kind: "command", detail: "Run the tests again", status: "done" },
  { id: "note-2", kind: "note", detail: "The tests pass now.", status: "done" },
  { id: "tool-d", kind: "edit", detail: "src/app.ts", status: "running" },
];

describe("Builder activity", () => {
  it("shows narration lines and grouped tool rows with failed attempts", async () => {
    render(() => <WorkRunCard run={{ ...builderRun("run-activity"), activity: ACTIVITY }} />);
    const feed = screen.getByRole("region", { name: "Builder activity" });
    expect(within(feed).getByText("I will check the build first.")).toBeTruthy();
    expect(within(feed).getByText("The tests pass now.")).toBeTruthy();
    const group = within(feed).getByRole("button", { name: /Ran 2 commands, Read 1 file/ });
    expect(within(group).getByText("1 failed")).toBeTruthy();
    group.click();
    await waitFor(() => expect(group.getAttribute("aria-expanded")).toBe("true"));
    expect(within(feed).getByText("Run the tests")).toBeTruthy();
    expect(within(feed).getByText("Failed")).toBeTruthy();
    const live = within(feed).getByRole("button", { name: /Edited 1 file/ });
    expect(within(live).getAllByText("src/app.ts").length).toBeGreaterThan(0);
  });

  it("keeps the activity of a finished run without a live line", () => {
    const run: ConversationWorkRun = {
      ...builderRun("run-done"),
      status: "completed",
      endedAt: new Date().toISOString(),
      activity: ACTIVITY,
    };
    render(() => <WorkRunCard run={run} />);
    const feed = screen.getByRole("region", { name: "Builder activity" });
    expect(within(feed).getByText("The tests pass now.")).toBeTruthy();
    expect(within(feed).queryByText("src/app.ts")).toBeNull();
  });

  it("folds old updates behind a button", () => {
    const activity = Array.from({ length: 20 }, (_, index) => ({
      id: `note-${index}`,
      kind: "note" as const,
      detail: `Update ${index}`,
      status: "done" as const,
    }));
    render(() => <WorkRunCard run={{ ...builderRun("run-long"), activity }} />);
    expect(screen.queryByText("Update 0")).toBeNull();
    expect(screen.getByText("Update 19")).toBeTruthy();
    screen.getByRole("button", { name: "Show 12 earlier updates" }).click();
    flush();
    expect(screen.getByText("Update 0")).toBeTruthy();
  });

  it("opens the Builder run folder in Marion Code from the work card shortcut", () => {
    const opened: { folder: string | null; threadId: string | undefined }[] = [];
    const run: ConversationWorkRun = {
      ...builderRun("run-marion-code"),
      folder: "/workspace/my-project",
    };
    render(() => (
      <WorkRunCard
        run={run}
        onOpenInMarionCode={(folder, threadId) => {
          opened.push({ folder, threadId });
        }}
      />
    ));
    screen.getByRole("button", { name: "Open in Marion Code" }).click();
    expect(opened).toEqual([{ folder: "/workspace/my-project", threadId: undefined }]);
  });

  it("opens the exact Builder thread in Marion Code when the run has a thread", () => {
    const opened: { folder: string | null; threadId: string | undefined }[] = [];
    const run: ConversationWorkRun = {
      ...builderRun("run-marion-code-thread"),
      folder: "/workspace/my-project",
      marionCodeThreadId: "thread-42",
    };
    render(() => (
      <WorkRunCard
        run={run}
        onOpenInMarionCode={(folder, threadId) => {
          opened.push({ folder, threadId });
        }}
      />
    ));
    screen.getByRole("button", { name: "Open in Marion Code" }).click();
    expect(opened).toEqual([{ folder: "/workspace/my-project", threadId: "thread-42" }]);
  });

  it.each([
    ["antigravity", "Antigravity"],
    ["opencode", "OpenCode"],
    ["ollama", "Ollama"],
  ] as const)("names the %s Builder provider on the work card", (provider, name) => {
    render(() => <WorkRunCard run={{ ...builderRun(`run-${provider}`), provider }} />);
    const card = screen.getByRole("region", { name: /^Builder: / });
    expect(within(card).getAllByText(new RegExp(name)).length).toBeGreaterThan(0);
  });

  it.each([
    ["builder", "Builder"],
    ["reporter", "Reporter"],
    ["builder_reporter", "Builder + Reporter"],
  ] as const)("shows the %s role of the agent that owns the work card", (roleMode, label) => {
    render(() => (
      <AgentStepsDisclosure
        steps={STEPS}
        defaultOpen={false}
        owner={{ ...agent("claude", "claude-opus-5-5"), title: "Engineer", roleMode }}
        facts={{ durationMs: 4_000, failed: 0, runtime: { provider: "claude", model: "claude-opus-5-5" } }}
      />
    ));
    const card = screen.getByRole("region", { name: (name) => name.startsWith(`${label}: `) });
    expect(within(card).getByText(label)).toBeTruthy();
  });

  it("shows the default role when the agent has no saved role", () => {
    render(() => (
      <AgentStepsDisclosure
        steps={STEPS}
        defaultOpen={false}
        owner={agent("claude", "claude-opus-5-5")}
        facts={{ durationMs: 4_000, failed: 0, runtime: { provider: "claude", model: "claude-opus-5-5" } }}
      />
    ));
    const card = screen.getByRole("region", { name: /^Builder \+ Reporter: / });
    expect(within(card).getByText("Builder + Reporter")).toBeTruthy();
  });

  it("triggers the Marion Code shortcut from a Reporter work card", () => {
    let opened = false;
    render(() => (
      <AgentStepsDisclosure
        steps={STEPS}
        defaultOpen={false}
        onOpenInMarionCode={() => {
          opened = true;
        }}
      />
    ));
    screen.getByRole("button", { name: "Open in Marion Code" }).click();
    expect(opened).toBe(true);
  });
});
