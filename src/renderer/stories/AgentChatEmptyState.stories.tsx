import type { RoutineFields } from "@marion/contracts/ipc";
import type { AgentProfile } from "@marion/ui/data";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { StoryConversation } from "./conversation-story-support";
import { STORY_AGENT, STORY_AGENTS } from "./fixtures";

const template = {
  name: "Desk Researcher",
  title: "Reads so you do not have to",
  description: "Turns a question into a brief with sources you can check in an afternoon.",
  avatarSeed: "desk-researcher",
  avatarHue: 215,
  avatarUrl: null,
} as const;
const templateRoutine = {
  name: "Morning reading list",
  instruction: "Collect what changed overnight in the areas I follow and rank it by relevance.",
  schedule: { kind: "daily", time: "07:30" },
} as const;

const AGENT: AgentProfile = {
  ...STORY_AGENT,
  id: "desk-researcher",
  name: template.name,
  title: template.title,
  description: template.description,
  threadId: "thread-desk-researcher",
  workspacePath: "/mock/Marion/Agents/desk-researcher",
  avatarSeed: template.avatarSeed,
  avatarHue: template.avatarHue,
  avatarUrl: template.avatarUrl,
  preview: "",
  time: "",
};

const ROUTINE: RoutineFields = {
  id: "routine-morning-reading-list",
  name: templateRoutine.name,
  instruction: templateRoutine.instruction,
  active: true,
  timezone: "Europe/Warsaw",
  trigger: {
    id: "trigger-morning-reading-list",
    routineId: "routine-morning-reading-list",
    schedule: templateRoutine.schedule,
    nextRunAt: "2026-10-24T05:30:00.000Z",
    createdAt: "2026-10-23T09:00:00.000Z",
    updatedAt: "2026-10-23T09:00:00.000Z",
  },
  createdAt: "2026-10-23T09:00:00.000Z",
  updatedAt: "2026-10-23T09:00:00.000Z",
};

function EmptyChat(props: { agent: AgentProfile; routines: RoutineFields[]; width?: string }) {
  return (
    <div style={{ width: props.width ?? "100%", height: "100vh" }}>
      <StoryConversation
        agent={props.agent}
        agents={[props.agent, ...STORY_AGENTS]}
        routines={props.routines}
        messages={[]}
      />
    </div>
  );
}

const meta = {
  title: "Conversation/Agent chat empty state",
  parameters: { layout: "fullscreen", a11y: { test: "error" } },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const TemplateAgent: Story = {
  render: () => <EmptyChat agent={AGENT} routines={[ROUTINE]} />,
};

export const TemplateAgentNarrow: Story = {
  render: () => <EmptyChat agent={AGENT} routines={[ROUTINE]} width="420px" />,
};

export const AgentWithoutRoutine: Story = {
  render: () => <EmptyChat agent={{ ...AGENT, description: "" }} routines={[]} />,
};
