import type { ConversationWorkRun } from "@marion/contracts/ipc";
import { WorkRunCard } from "@marion/ui/features/conversation/WorkRunCard";
import { For } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

const NOW = Date.now();

function at(secondsAgo: number): string {
  return new Date(NOW - secondsAgo * 1_000).toISOString();
}

const WORKING: ConversationWorkRun = {
  id: "a1b2c3d4",
  kind: "coder",
  provider: "claude",
  model: "claude-opus-5-5",
  effort: "medium",
  title: "Inspect the Marion HQ / Marion Mystery code and list the broken scene loaders, with the file of each",
  folder: "/Users/henly/Code/marion-hq",
  url: null,
  status: "running",
  startedAt: at(72),
  endedAt: null,
  steps: [{ id: "a1b2c3d4:0", kind: "start", detail: "/Users/henly/Code/marion-hq" }],
  error: null,
  context: { used: 312_400, window: 1_000_000 },
  usage: {
    tokens: { input: 48_210, cached: 1_284_000, cacheWrite: 96_400, output: 38_900, reasoning: 12_300 },
    costUsd: 3.42,
    limit: { kind: "five-hour", startPercent: 21, usedPercent: 34, resetsAt: NOW + 7_200_000 },
    taskPercent: 13,
    taskBasis: "limit",
    sessions: 3,
    contextTokens: 312_400,
  },
};

const ACTIVITY: NonNullable<ConversationWorkRun["activity"]> = [
  { id: "note-1", kind: "note", detail: "I start by finding the scene loaders and running the tests.", status: "done" },
  { id: "tool-1", kind: "search", detail: "loadScene", status: "done" },
  { id: "tool-2", kind: "read", detail: "scenes/loader.ts", status: "done" },
  { id: "tool-3", kind: "command", detail: "Run the scene tests", status: "failed" },
  { id: "tool-4", kind: "command", detail: "Install the missing test dependency", status: "done" },
  { id: "tool-5", kind: "command", detail: "Run the scene tests again", status: "done" },
  { id: "note-2", kind: "note", detail: "Two loaders point at removed files. I fix both now.", status: "done" },
  { id: "tool-6", kind: "edit", detail: "scenes/mystery.ts", status: "done" },
  { id: "tool-7", kind: "edit", detail: "scenes/hq.ts", status: "running" },
];

const DONE: ConversationWorkRun = {
  ...WORKING,
  id: "b2c3d4e5",
  title: "Fix the login redirect after sign-in",
  status: "completed",
  startedAt: at(260),
  endedAt: at(110),
  steps: [
    { id: "b2c3d4e5:0", kind: "start", detail: "/Users/henly/Code/marion-hq" },
    { id: "b2c3d4e5:1", kind: "finish", detail: "" },
  ],
  context: { used: 46_805, window: 200_000 },
  usage: {
    tokens: { input: 1_204, cached: 402_000, cacheWrite: 31_800, output: 9_700, reasoning: 0 },
    costUsd: 0.86,
    limit: null,
    taskPercent: 6,
    taskBasis: "tokens",
    sessions: 1,
    contextTokens: 46_805,
  },
};

const CLOUD_FAILED: ConversationWorkRun = {
  id: "c3d4e5f6",
  kind: "cloud",
  provider: "claude",
  model: null,
  effort: null,
  title: "Add the level select screen to Videogame",
  folder: "/Users/henly/Code/Videogame",
  url: null,
  status: "failed",
  startedAt: at(180),
  endedAt: at(30),
  steps: [
    { id: "c3d4e5f6:0", kind: "launch-repo", detail: "henlyfilms/Videogame" },
    {
      id: "c3d4e5f6:1",
      kind: "error",
      detail:
        "Claude Code does not trust /Users/henly/Code/Videogame yet. Open Terminal, run claude in that folder once, and accept the trust prompt. Then ask again.",
    },
  ],
  error:
    "Claude Code does not trust /Users/henly/Code/Videogame yet. Open Terminal, run claude in that folder once, and accept the trust prompt. Then ask again.",
};

const CLOUD_STARTED: ConversationWorkRun = {
  ...CLOUD_FAILED,
  id: "d4e5f6a7",
  status: "completed",
  url: "https://claude.ai/code/session_01AbC",
  startedAt: at(40),
  endedAt: at(28),
  steps: [
    { id: "d4e5f6a7:0", kind: "launch-repo", detail: "henlyfilms/Videogame" },
    { id: "d4e5f6a7:1", kind: "link", detail: "https://claude.ai/code/session_01AbC" },
  ],
  error: null,
};

const CODEX_STOPPED: ConversationWorkRun = {
  ...WORKING,
  id: "e5f6a7b8",
  provider: "codex",
  model: "gpt-6.2-sol",
  title: "Update the README start steps",
  status: "stopped",
  startedAt: at(400),
  endedAt: at(350),
  steps: [
    { id: "e5f6a7b8:0", kind: "start", detail: "/Users/henly/Code/marion-hq" },
    { id: "e5f6a7b8:1", kind: "stop", detail: "" },
  ],
};

const SESSION = { usedPercent: 42, resetsAt: NOW + 3 * 60 * 60 * 1_000 };

const meta = {
  title: "Conversation/Work run card",
  component: WorkRunCard,
  render: (args) => (
    <main style={{ width: "min(720px, 100%)", "box-sizing": "border-box", padding: "var(--marion-space-4)" }}>
      <WorkRunCard {...args} />
    </main>
  ),
  args: { run: WORKING, session: SESSION, onOpenLink: () => undefined },
  parameters: { layout: "centered", a11y: { test: "error" } },
} satisfies Meta<typeof WorkRunCard>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Working: Story = {};

export const Done: Story = { args: { run: DONE } };

export const WorkingWithActivity: Story = { args: { run: { ...WORKING, activity: ACTIVITY } } };

export const WaitsForTheOwner: Story = {
  args: {
    run: {
      ...WORKING,
      activity: ACTIVITY,
      waitingForOwner: "Run the command: rm -rf dist && bun run build",
      marionCodeThreadId: "thread-1",
    },
    onOpenInMarionCode: () => undefined,
  },
};

export const DoneWithActivity: Story = {
  args: {
    run: {
      ...DONE,
      activity: ACTIVITY.map((entry) => ({ ...entry, status: entry.status === "running" ? "done" : entry.status })),
    },
  },
};

export const CloudStarted: Story = { args: { run: CLOUD_STARTED } };

export const StoppedOnAnError: Story = { args: { run: CLOUD_FAILED, session: null } };

export const Stopped: Story = { args: { run: CODEX_STOPPED, session: null } };

const NEW_PROVIDER_RUNS: readonly ConversationWorkRun[] = [
  {
    ...DONE,
    id: "c3d4e5f6",
    provider: "antigravity",
    model: "gemini-4-neon",
    title: "Check the importer against three old export files",
    marionCodeThreadId: "story-thread-antigravity",
  },
  {
    ...DONE,
    id: "d4e5f6a7",
    provider: "opencode",
    model: null,
    effort: null,
    title: "Rename the session filter keys",
    marionCodeThreadId: "story-thread-opencode",
  },
  {
    ...DONE,
    id: "e5f6a7b9",
    provider: "ollama",
    model: null,
    effort: null,
    title: "Sort the changelog entries by date",
    marionCodeThreadId: "story-thread-ollama",
  },
];

export const NewBuilderProviders: Story = {
  render: () => (
    <main
      style={{
        display: "grid",
        gap: "var(--marion-space-3)",
        width: "min(720px, 100%)",
        "box-sizing": "border-box",
        padding: "var(--marion-space-4)",
      }}
    >
      <For each={NEW_PROVIDER_RUNS}>{(run) => <WorkRunCard run={run} onOpenInMarionCode={() => undefined} />}</For>
    </main>
  ),
};

export const AllStates: Story = {
  render: () => (
    <main
      style={{
        display: "grid",
        gap: "var(--marion-space-3)",
        width: "min(720px, 100%)",
        "box-sizing": "border-box",
        padding: "var(--marion-space-4)",
      }}
    >
      <WorkRunCard run={WORKING} session={SESSION} />
      <WorkRunCard run={DONE} session={SESSION} />
      <WorkRunCard run={CLOUD_STARTED} session={SESSION} onOpenLink={() => undefined} />
      <WorkRunCard run={CLOUD_FAILED} />
      <WorkRunCard run={CODEX_STOPPED} />
    </main>
  ),
};
