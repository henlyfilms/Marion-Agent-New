import type { ConversationWorkRun } from "@marion/contracts/ipc";
import { LiveActivityRow, LivePlanCard } from "@marion/ui/features/conversation/LivePlanCard";
import { type ParallelWorker, ParallelWorkPill } from "@marion/ui/features/conversation/ParallelWorkPill";
import { StepsRingPill } from "@marion/ui/features/conversation/StepsRingPill";
import type { TaskListItem } from "@marion/ui/features/conversation/TaskList";
import { WorkRunCard } from "@marion/ui/features/conversation/WorkRunCard";
import type { JSX } from "@solidjs/web";
import { createSignal, onSettled } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";

const NOW = Date.now();

const RELEASE_STEPS: TaskListItem[] = [
  { id: "0", label: "Check uncommitted changes are all mine", state: "done" },
  { id: "1", label: "Run every test layer", state: "active" },
  { id: "2", label: "Commit v1.6", state: "pending" },
  { id: "3", label: "Install and confirm Sift runs", state: "pending" },
];

const RELEASE_SUMMARY = "Checking everything, then committing and installing v1.6.";

const RUNNING_COMMAND = {
  text: "Running helper/.venv/bin/python -m pytest tests/ -q --maxfail=1",
  startedAt: NOW - 57_000,
  lines: [
    "Reading git status",
    "Running git diff --stat",
    "Running bun run test:desktop",
    "Running helper/.venv/bin/python -m pytest tests/ -q --maxfail=1",
  ],
};

const TOOL_OUTPUT = {
  text: "Running bun run test:desktop -- src/phone",
  startedAt: NOW - 14_000,
  command: "bun run test:desktop -- src/phone",
  output: [
    " ✓ src/phone/transport.test.ts (12 tests) 41ms",
    " ✓ src/phone/reconnect.test.ts (8 tests) 77ms",
    " ❯ src/phone/pairing.test.ts (4 tests | 1 failed) 120ms",
    "   × pairs again after the phone sleeps",
  ].join("\n"),
};

const TOOL_NO_OUTPUT = {
  text: "Running git push origin rework/marion-agent-v2",
  startedAt: NOW - 3_000,
  command: "git push origin rework/marion-agent-v2",
  output: "",
};

function ago(seconds: number): string {
  return new Date(NOW - seconds * 1_000).toISOString();
}

const BUILDER_WITH_PLAN: ConversationWorkRun = {
  id: "builder-plan",
  kind: "coder",
  provider: "codex",
  model: "gpt-5.5-codex",
  effort: "medium",
  title: "Fix the phone reconnect after the Mac sleeps and the relay drops",
  folder: "/Users/test/Marion",
  url: null,
  marionCodeThreadId: "thread-phone",
  status: "running",
  startedAt: ago(240),
  endedAt: null,
  steps: [{ id: "start", kind: "start", detail: "/Users/test/Marion" }],
  activity: [
    { id: "a1", kind: "read", detail: "src/phone/transport.ts", status: "done" },
    { id: "a2", kind: "command", detail: "bun run test:desktop -- src/phone", status: "running" },
  ],
  plan: {
    explanation: "Find why the phone does not reconnect, fix it, and prove it with a test.",
    steps: [
      { id: "1", text: "Read the reconnect code", status: "completed" },
      { id: "2", text: "Reproduce the drop in a test", status: "completed" },
      { id: "3", text: "Fix the retry timer", status: "inProgress", activeText: "Fixing the retry timer" },
      { id: "4", text: "Run the phone tests", status: "pending" },
    ],
  },
  error: null,
};

const WORKERS: ParallelWorker[] = [
  {
    id: "pricing",
    kind: "subagent",
    title: "Compare plan limits",
    startedAt: new Date(NOW - 74_000).toISOString(),
    detail: "apps/auth-api/src/components/pricing/plan-copy.ts",
  },
  {
    id: "competitors",
    kind: "subagent",
    title: "Find competitor prices",
    startedAt: new Date(NOW - 41_000).toISOString(),
    detail: "AI agent app team plan price per seat",
  },
  {
    id: "notes",
    kind: "subagent",
    title: "Draft release notes",
    startedAt: new Date(NOW - 12_000).toISOString(),
    detail: "git log v0.41.0..HEAD --oneline",
  },
];

const BUILDERS: ParallelWorker[] = [
  {
    id: "builder-ios",
    kind: "builder",
    title: "Fix the phone reconnect",
    startedAt: new Date(NOW - 312_000).toISOString(),
    detail: "bun run test:desktop -- src/phone/transport.test.ts",
    threadId: "thread-ios",
  },
  {
    id: "builder-docs",
    kind: "builder",
    title: "Update the setup guide",
    startedAt: new Date(NOW - 95_000).toISOString(),
    detail: "docs/setup.md",
    threadId: "thread-docs",
  },
];

function Column(props: { children: JSX.Element }) {
  return (
    <div
      style={{
        padding: "32px",
        width: "560px",
        display: "flex",
        "flex-direction": "column",
        "align-items": "flex-start",
        gap: "24px",
      }}
    >
      {props.children}
    </div>
  );
}

const meta = {
  title: "Conversation/LiveWork",
  component: LivePlanCard,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof LivePlanCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const StepsPill: Story = {
  args: { summary: RELEASE_SUMMARY, items: RELEASE_STEPS, activity: null },
  render: () => (
    <Column>
      <StepsRingPill done={1} total={5} />
      <StepsRingPill done={3} total={5} />
      <StepsRingPill done={5} total={5} />
    </Column>
  ),
};

export const LivePlan: Story = {
  args: { summary: RELEASE_SUMMARY, items: RELEASE_STEPS, activity: RUNNING_COMMAND },
  render: (args) => (
    <Column>
      <LivePlanCard {...args} />
    </Column>
  ),
};

export const LivePlanGrowing: Story = {
  args: { summary: RELEASE_SUMMARY, items: RELEASE_STEPS, activity: RUNNING_COMMAND },
  render: (args) => {
    const [items, setItems] = createSignal<TaskListItem[]>(RELEASE_STEPS);
    const [done, setDone] = createSignal(false);
    onSettled(() => {
      const timers = [
        window.setTimeout(
          () => setItems((current) => [...current, { id: "4", label: "Write the release notes", state: "pending" }]),
          1_200,
        ),
        window.setTimeout(
          () => setItems((current) => current.map((item) => ({ ...item, state: "done" as const }))),
          2_400,
        ),
        window.setTimeout(() => setDone(true), 3_000),
      ];
      return () => {
        for (const timer of timers) window.clearTimeout(timer);
      };
    });
    return (
      <Column>
        <LivePlanCard
          {...args}
          items={items()}
          activity={done() ? null : args.activity}
          end={done() ? { text: "5 of 5 tasks done", complete: true } : null}
        />
      </Column>
    );
  },
};

export const EndedPlan: Story = {
  args: {
    summary: RELEASE_SUMMARY,
    items: RELEASE_STEPS.map((item, index) => ({ ...item, state: index < 2 ? "done" : "pending" })),
    activity: null,
    end: { text: "Stopped · 2 of 4 tasks done", complete: false },
  },
  render: (args) => (
    <Column>
      <LivePlanCard {...args} />
    </Column>
  ),
};

export const ActivityOnly: Story = {
  args: { summary: RELEASE_SUMMARY, items: RELEASE_STEPS, activity: RUNNING_COMMAND },
  render: () => (
    <Column>
      <LiveActivityRow activity={RUNNING_COMMAND} />
    </Column>
  ),
};

export const SubagentsRunning: Story = {
  args: { summary: RELEASE_SUMMARY, items: RELEASE_STEPS, activity: null },
  render: () => (
    <Column>
      <ParallelWorkPill workers={WORKERS} onOpenWorker={() => undefined} />
    </Column>
  ),
};

export const BuildersAndSubagents: Story = {
  args: { summary: RELEASE_SUMMARY, items: RELEASE_STEPS, activity: null },
  render: () => (
    <Column>
      <ParallelWorkPill
        workers={[...BUILDERS, ...WORKERS.slice(0, 1)]}
        onOpenWorker={() => undefined}
        onOpenThread={() => undefined}
      />
    </Column>
  ),
};

export const ToolOutput: Story = {
  args: { summary: RELEASE_SUMMARY, items: RELEASE_STEPS, activity: TOOL_OUTPUT },
  render: () => (
    <Column>
      <LivePlanCard summary={RELEASE_SUMMARY} items={RELEASE_STEPS} activity={TOOL_OUTPUT} />
      <LiveActivityRow activity={TOOL_NO_OUTPUT} />
    </Column>
  ),
};

export const BuilderPlan: Story = {
  args: { summary: RELEASE_SUMMARY, items: RELEASE_STEPS, activity: null },
  render: () => (
    <Column>
      <WorkRunCard run={BUILDER_WITH_PLAN} session={null} />
    </Column>
  ),
};

export const BuilderPlanPhone: Story = {
  args: { summary: RELEASE_SUMMARY, items: RELEASE_STEPS, activity: null },
  render: () => (
    <div style={{ padding: "16px", width: "390px", "box-sizing": "border-box" }}>
      <WorkRunCard run={BUILDER_WITH_PLAN} session={null} onStop={() => undefined} />
    </div>
  ),
};
