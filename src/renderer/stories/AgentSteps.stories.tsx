import { AGENT_ROLE_MODES } from "@marion/contracts/ipc";
import { AgentActivityIndicator } from "@marion/ui/features/conversation/AgentActivity";
import { type AgentStep, AgentStepsDisclosure } from "@marion/ui/features/conversation/AgentSteps";
import { createSignal, For, onSettled } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { STORY_AGENT, STORY_AGENTS } from "./fixtures";

const STEPS: AgentStep[] = [
  {
    id: "t1",
    kind: "thinking",
    text: "The user wants this week planned. I check what I already know about their routine first.",
  },
  { id: "p1", kind: "progress", text: "Searching its memories…" },
  { id: "p2", kind: "progress", text: "Searched its memories: 3 found" },
  { id: "p3", kind: "progress", text: "Using the skill todoist-cli…" },
  { id: "p4", kind: "progress", text: "Gathering the relevant information…" },
  { id: "p5", kind: "progress", text: "Reviewing the information I gathered…" },
  {
    id: "t2",
    kind: "thinking",
    text: "Two tasks are overdue. Friday has no meetings, so the deep-work block fits there.",
  },
  { id: "p6", kind: "progress", text: "Updating its memories…" },
];

const MEMORY: AgentStep[] = [
  {
    id: "m1",
    kind: "memory",
    change: { memoryId: "m1", action: "saved", text: "Keeps mornings (8–11) for writing. No meetings before 11." },
  },
  {
    id: "m2",
    kind: "memory",
    change: {
      memoryId: "m2",
      action: "updated",
      text: "Uses the Todoist project “Work 2026” for all work tasks.",
      previousText: "Uses the Todoist project “Work” for all work tasks.",
    },
  },
  {
    id: "m3",
    kind: "memory",
    change: { memoryId: "m3", action: "forgotten", text: "Prefers plans as one long bulleted list." },
  },
  {
    id: "m4",
    kind: "memory",
    change: { memoryId: "m4", action: "notChanged", text: "Sends the weekly report on Friday at 16:00." },
  },
];

const meta = {
  title: "Conversation/AgentSteps",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

function stepText(step: AgentStep | undefined): string | null {
  return step && step.kind !== "memory" ? step.text : null;
}

export const Running: Story = {
  render: () => {
    const [shown, setShown] = createSignal(1);
    onSettled(() => {
      const timer = window.setInterval(() => setShown((count) => (count >= STEPS.length ? 1 : count + 1)), 1_000);
      return () => window.clearInterval(timer);
    });
    return (
      <div style={{ width: "640px" }}>
        <AgentActivityIndicator agent={STORY_AGENTS[0]} label="Working on it…" detail={stepText(STEPS[shown() - 1])} />
      </div>
    );
  },
};

export const RunningClosed: Story = {
  render: () => (
    <div style={{ width: "640px" }}>
      <AgentActivityIndicator
        agent={STORY_AGENTS[0]}
        label="Working on it…"
        detail="Gathering the relevant information…"
      />
    </div>
  ),
};

export const Finished: Story = {
  render: () => (
    <div style={{ width: "640px" }}>
      <AgentStepsDisclosure
        steps={[...STEPS, ...MEMORY]}
        defaultOpen={false}
        facts={{ durationMs: 74_000, failed: 1 }}
      />
    </div>
  ),
};

export const FinishedOpen: Story = {
  render: () => (
    <div style={{ width: "640px" }}>
      <AgentStepsDisclosure steps={[...STEPS, ...MEMORY]} defaultOpen />
    </div>
  ),
};

export const MemoryCountOnly: Story = {
  render: () => (
    <div style={{ width: "640px" }}>
      <AgentStepsDisclosure
        steps={[{ id: "s", kind: "memory-summary", text: "Memory: 2 saved, 0 updated, 1 forgotten." }]}
        defaultOpen
      />
    </div>
  ),
};

export const FailedSteps: Story = {
  render: () => (
    <div style={{ width: "640px" }}>
      <AgentStepsDisclosure
        steps={[
          { id: "p1", kind: "progress", text: "Working through the next tool-assisted step…" },
          {
            id: "p2",
            kind: "progress",
            text: "A tool step failed; reviewing the result and deciding what to try next…",
            error:
              "Error: ENOENT: no such file or directory, open '/Users/me/project/config/settings.json'\n    at Object.openSync (node:fs:573:3)",
          },
          { id: "p3", kind: "progress", text: "Working through the next tool-assisted step…" },
          {
            id: "p4",
            kind: "progress",
            text: "A tool step failed; reviewing the result and deciding what to try next…",
            error: "npm ERR! code E404\nnpm ERR! 404 Not Found - GET https://registry.npmjs.org/@acme%2fwidgets",
          },
        ]}
        defaultOpen
        facts={{ durationMs: 42_000, failed: 2 }}
      />
    </div>
  ),
};

export const StepFreeTurn: Story = {
  render: () => (
    <div style={{ width: "640px" }}>
      <AgentActivityIndicator agent={STORY_AGENTS[0]} label="Thinking it through…" since={Date.now() - 12_000} />
    </div>
  ),
};

export const ColdLocalModel: Story = {
  render: () => (
    <div style={{ width: "640px" }}>
      <AgentActivityIndicator
        agent={STORY_AGENTS[0]}
        label="Thinking it through…"
        detail="Loading up the model…"
        since={Date.now() - 21_000}
      />
    </div>
  ),
};

export const StreamingBurst: Story = {
  render: () => {
    const startedAt = Date.now();
    const [tick, setTick] = createSignal(0);
    onSettled(() => {
      const timer = window.setInterval(() => setTick((count) => (count >= 400 ? 0 : count + 1)), 25);
      return () => window.clearInterval(timer);
    });
    const shown = () => Math.min(STEPS.length, Math.floor(tick() / 40));
    const latest = () => {
      const step = STEPS[shown() - 1];
      return step?.kind === "progress" ? step : undefined;
    };
    return (
      <div style={{ width: "640px" }}>
        <AgentActivityIndicator
          agent={STORY_AGENTS[0]}
          label="Working on it…"
          detail={latest()?.text ?? null}
          since={startedAt}
        />
      </div>
    );
  },
};

export const ReporterFinished: Story = {
  render: () => (
    <div style={{ width: "640px" }}>
      <AgentStepsDisclosure
        steps={STEPS}
        defaultOpen={false}
        owner={STORY_AGENTS[0]}
        facts={{
          durationMs: 74_000,
          failed: 0,
          runtime: { provider: "claude", model: "claude-opus-5-5", effort: "medium" },
        }}
      />
    </div>
  ),
};

export const OwnerRoles: Story = {
  render: () => (
    <div style={{ width: "640px", display: "grid", gap: "var(--marion-space-3)" }}>
      <For each={AGENT_ROLE_MODES}>
        {(roleMode) => (
          <AgentStepsDisclosure
            steps={STEPS}
            defaultOpen={false}
            owner={{ ...STORY_AGENT, roleMode }}
            facts={{
              durationMs: 74_000,
              failed: 0,
              runtime: { provider: "claude", model: "claude-opus-5-5", effort: "medium" },
            }}
          />
        )}
      </For>
    </div>
  ),
};
