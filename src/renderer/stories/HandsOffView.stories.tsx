import type { AgentApproval } from "@marion/contracts/ipc";
import type { AgentMessage } from "@marion/ui/data";
import { HandsOffView } from "@marion/ui/features/hands-off/HandsOffView";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { STORY_AGENT, STORY_AGENTS } from "./fixtures";

const SPEECH = [
  0, 0, 0.05, 0.3, 0.55, 0.4, 0.7, 0.5, 0.2, 0.05, 0, 0, 0.1, 0.45, 0.8, 0.6, 0.35, 0.6, 0.9, 0.5, 0.25, 0.4, 0.65, 0.5,
];

const MESSAGES: AgentMessage[] = [
  {
    id: "hands-off-owner",
    author: "you",
    body: "Ask the research agent for the three best flights to Lisbon next Friday and tell me the cheapest.",
    time: "09:12",
  },
  {
    id: "hands-off-agent",
    author: "agent",
    body: "I sent the flight search to **Scout**. The cheapest option so far is TAP at 7:40, for 182 euros. I will tell you when Scout finishes.",
    time: "09:13",
  },
];

const APPROVAL: AgentApproval = {
  requestId: "hands-off-approval",
  agentId: STORY_AGENT.id,
  threadId: "thread-story",
  turnId: "turn-story",
  kind: "command",
  command: "git push origin main",
  cwd: "~/Marion/Agents/site",
  reason: "Publish the fixed booking page.",
  grantRoot: null,
  permissions: null,
};

const meta = {
  title: "Conversation/HandsOffView",
  component: HandsOffView,
  args: {
    agent: STORY_AGENT,
    agents: STORY_AGENTS,
    onChangeLead: fn(),
    phase: "listening",
    muted: false,
    levels: SPEECH,
    error: null,
    downloadProgress: null,
    messages: MESSAGES,
    approval: null,
    onApprove: fn(async () => false),
    onDecline: fn(async () => false),
    onToggleMute: fn(),
    onInterrupt: fn(),
    onExit: fn(),
  },
} satisfies Meta<typeof HandsOffView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Listening: Story = {};
export const Empty: Story = { args: { messages: [] } };
export const Speaking: Story = { args: { phase: "speaking" } };
export const Thinking: Story = { args: { phase: "thinking" } };
export const Muted: Story = { args: { muted: true } };
export const WaitingForApproval: Story = {
  args: { phase: "thinking", approval: { approval: APPROVAL, agentName: STORY_AGENT.name, more: 1 } },
};
