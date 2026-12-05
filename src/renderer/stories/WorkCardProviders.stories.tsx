import type { ConversationWorkRun, ConversationWorkRunUsage } from "@marion/contracts/ipc";
import { AgentActivityIndicator } from "@marion/ui/features/conversation/AgentActivity";
import { type AgentStep, AgentStepsDisclosure } from "@marion/ui/features/conversation/AgentSteps";
import type { TraceSpan } from "@marion/ui/features/conversation/TraceWaterfall";
import { WorkRunCard } from "@marion/ui/features/conversation/WorkRunCard";
import { For } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { STORY_AGENTS } from "./fixtures";

const meta = {
  title: "Conversation/Work card providers",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const STARTED_AT = Date.now() - 131_000;

const STEPS: AgentStep[] = [
  { id: "p1", kind: "progress", text: "Reading the file progress.md…" },
  { id: "p2", kind: "progress", text: "Searching the code for scene loaders…" },
  {
    id: "t1",
    kind: "thinking",
    text: "Two loaders read the wrong folder. I check the third one before I change them.",
  },
  { id: "p3", kind: "progress", text: "Running the tests…" },
];

const SPANS: TraceSpan[] = [
  { id: "agent", icon: "agent", parentId: null, name: "Barry", detail: "Turn", kind: "model", start: 0, end: 9_000 },
  {
    id: "read",
    icon: "read",
    parentId: "agent",
    name: "read",
    detail: "progress.md",
    kind: "tool",
    start: 0,
    end: 800,
  },
  { id: "think", icon: "thinking", parentId: "agent", name: "Thinking", kind: "model", start: 900, end: 4_000 },
  {
    id: "test",
    icon: "agent",
    parentId: "agent",
    name: "bash",
    detail: "bun test",
    kind: "tool",
    start: 4_100,
    end: 9_000,
  },
];

const TRACE = { spans: () => SPANS, keyboard: "mac" as const };

const USAGE: ConversationWorkRunUsage = {
  tokens: { input: 52_000, cached: 3_800_000, cacheWrite: 41_000, output: 48_000, reasoning: 9_000 },
  costUsd: null,
  contextTokens: 72_300,
  taskPercent: 22,
  taskBasis: "tokens",
  sessions: 1,
  limit: { kind: "five-hour", startPercent: 5, usedPercent: 7, resetsAt: Date.now() + 2 * 3_600_000 },
};

const PROVIDERS = [
  { provider: "claude", model: "claude-opus-5-5", usage: USAGE, context: { used: 72_300, window: 1_000_000 } },
  {
    provider: "antigravity",
    model: "gemini-4-neon",
    usage: { ...USAGE, limit: null },
    context: { used: 63_200, window: 1_000_000 },
  },
  {
    provider: "codex",
    model: "gpt-6.2-sol",
    usage: { ...USAGE, limit: null },
    context: { used: 58_000, window: 272_000 },
  },
  { provider: "opencode", model: "ollama/qwen3.5:9b", usage: null, context: null },
] as const;

const ACCOUNT = { usedPercent: 11, resetsAt: Date.now() + 2 * 3_600_000 };

const BUILDER: ConversationWorkRun = {
  id: "builder-run",
  kind: "coder",
  provider: "gemini",
  title: "Fix the scene loaders",
  status: "running",
  startedAt: new Date(STARTED_AT).toISOString(),
  endedAt: null,
  model: "gemini-4-neon",
  effort: "medium",
  url: null,
  folder: null,
  error: null,
  steps: [{ id: "b1", kind: "start", detail: "src/scenes/loader.ts" }],
  usage: { ...USAGE, limit: null },
  context: { used: 41_000, window: 1_000_000 },
};

export const LiveAndFinished: Story = {
  render: () => (
    <div style={{ width: "720px", display: "grid", gap: "16px" }}>
      <For each={PROVIDERS}>
        {(entry) => (
          <div data-provider-row={entry.provider} style={{ display: "grid", gap: "8px" }}>
            <AgentActivityIndicator
              agent={STORY_AGENTS[0]}
              label="Working on it…"
              detail="Running the tests…"
              since={STARTED_AT}
              startedAt={STARTED_AT}
              runtime={{ provider: entry.provider, model: entry.model, reasoningEffort: "medium" }}
              steps={STEPS}
              trace={TRACE}
              usage={entry.usage}
              context={entry.context}
              plan={ACCOUNT}
            />
            <AgentStepsDisclosure
              steps={STEPS}
              defaultOpen={false}
              reporter={STORY_AGENTS[0]}
              trace={TRACE}
              usage={entry.usage}
              context={entry.context}
              plan={ACCOUNT}
              facts={{
                durationMs: 91_000,
                failed: 0,
                runtime: { provider: entry.provider, model: entry.model, effort: "medium" },
              }}
            />
          </div>
        )}
      </For>
      <div data-provider-row="builder">
        <WorkRunCard run={BUILDER} trace={TRACE} session={ACCOUNT} showFiveHourPercent />
      </div>
    </div>
  ),
};
