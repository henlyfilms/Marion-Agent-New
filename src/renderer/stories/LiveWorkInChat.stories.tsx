import type { ConversationWorkRun } from "@marion/contracts/ipc";
import type { AgentMessage } from "@marion/ui/data";
import { onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { createConversationController } from "../src/features/conversation/Conversation";
import { ConversationView } from "../src/features/conversation/ConversationView";
import { ConversationControllerProvider } from "../src/features/conversation/conversation-controller-context";
import { CONVERSATION_STORY_ARGS, StoryAppProviders, StoryScopedProviders } from "./conversation-story-support";
import { createMockMarion } from "./mock-marion";

const NOW = Date.now();
const TURN = "live-work-turn";

function at(secondsAgo: number): string {
  return new Date(NOW - secondsAgo * 1_000).toISOString();
}

const BUILDER_RUN: ConversationWorkRun = {
  id: "builder-phone",
  kind: "coder",
  provider: "codex",
  model: "gpt-5.5-codex",
  effort: "medium",
  title: "Fix the phone reconnect",
  folder: "/Users/test/Marion",
  url: null,
  marionCodeThreadId: "thread-phone",
  status: "running",
  startedAt: at(240),
  endedAt: null,
  steps: [{ id: "start", kind: "start", detail: "/Users/test/Marion" }],
  activity: [
    { id: "a1", kind: "read", detail: "src/phone/transport.ts", status: "done" },
    { id: "a2", kind: "command", detail: "bun run test:desktop -- src/phone/transport.test.ts", status: "running" },
  ],
  error: null,
};

const MESSAGES: AgentMessage[] = [
  {
    id: "live-work-ask",
    author: "you",
    body: "Check everything, then commit and install v1.6.",
    time: "10:01",
    createdAt: at(80),
    kind: "text",
  },
  {
    id: "live-work-plan",
    author: "agent",
    body: "",
    time: "10:01",
    createdAt: at(57),
    turnId: TURN,
    kind: "plan",
    streaming: true,
    plan: {
      explanation: "Checking everything, then committing and installing v1.6.",
      stopped: false,
      steps: [
        { id: "0", text: "Check uncommitted changes are all mine", status: "completed" },
        { id: "1", text: "Run every test layer", status: "inProgress" },
        { id: "2", text: "Commit v1.6", status: "pending" },
        { id: "3", text: "Install and confirm Sift runs", status: "pending" },
      ],
    },
  },
  {
    id: "live-work-subagents",
    author: "agent",
    body: "",
    time: "10:02",
    createdAt: at(40),
    turnId: TURN,
    kind: "subagents",
    streaming: true,
    subagents: [
      {
        id: "sub-notes",
        title: "Draft release notes",
        agentType: null,
        prompt: "Collect the changes since v1.5.",
        status: "running",
        startedAt: at(40),
        endedAt: null,
        steps: [{ id: "sub-notes:0", kind: "command", text: "git log v1.5..HEAD --oneline" }],
        error: null,
      },
    ],
  },
  {
    id: "live-work-builder",
    author: "agent",
    body: "",
    time: "09:58",
    createdAt: at(240),
    kind: "text",
    actionMarker: { kind: "work-run", run: BUILDER_RUN, timestamp: at(240) },
  },
];

type ChatProps = Partial<Parameters<typeof ConversationView>[0]>;

function LiveWorkChat(props: ChatProps) {
  const previousApi = window.marion;
  const mock = createMockMarion();
  const controller = createConversationController({ onTypingChange: CONVERSATION_STORY_ARGS.onTypingChange });
  window.marion = mock.api;
  onCleanup(() => {
    mock.dispose();
    window.marion = previousApi;
  });
  return (
    <div class="conversation-story-frame">
      <StoryAppProviders>
        <ConversationControllerProvider controller={controller}>
          <StoryScopedProviders>
            <ConversationView {...CONVERSATION_STORY_ARGS} {...props} />
          </StoryScopedProviders>
        </ConversationControllerProvider>
      </StoryAppProviders>
    </div>
  );
}

const meta = {
  title: "Conversation/LiveWorkInChat",
  component: LiveWorkChat,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof LiveWorkChat>;
export default meta;
type Story = StoryObj<typeof meta>;

export const PlanWithLiveActivity: Story = {
  args: {
    messages: MESSAGES,
    activeTurnId: TURN,
    activityDetail: "Running helper/.venv/bin/python -m pytest tests/ -q",
    activityRunning: true,
    activityKind: "running",
  },
};

export const ToolWithoutPlan: Story = {
  args: {
    messages: MESSAGES.filter((message) => message.kind !== "plan"),
    activeTurnId: TURN,
    activityDetail: "Running bun run test:desktop",
    activityRunning: true,
    activityKind: "running",
    activityTool: {
      id: "tool-1",
      startedAt: at(9),
      command: "bun run test:desktop -- src/phone",
      output: " ✓ src/phone/transport.test.ts (12 tests) 41ms\n ✓ src/phone/reconnect.test.ts (8 tests) 77ms",
      status: "running",
    },
  },
};

export const WorkersEnded: Story = {
  args: {
    messages: MESSAGES.map((message) => {
      if (message.kind === "plan" && message.plan)
        return {
          ...message,
          streaming: false,
          plan: {
            ...message.plan,
            steps: message.plan.steps.map((step) => ({ ...step, status: "completed" as const })),
          },
        };
      if (message.kind === "subagents")
        return {
          ...message,
          streaming: false,
          subagents: message.subagents?.map((subagent) => ({
            ...subagent,
            status: "completed" as const,
            endedAt: at(5),
          })),
        };
      if (message.actionMarker?.kind === "work-run")
        return {
          ...message,
          actionMarker: {
            ...message.actionMarker,
            run: { ...message.actionMarker.run, status: "completed" as const, endedAt: at(5) },
          },
        };
      return message;
    }),
  },
};
