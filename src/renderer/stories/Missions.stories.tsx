import type { Mission } from "@marion/contracts/ipc";
import { MissionCard } from "@marion/ui/features/missions/MissionCard";
import { MissionEditor } from "@marion/ui/features/missions/MissionEditor";
import { type MissionEditTarget, MissionPanel } from "@marion/ui/features/missions/MissionPanel";
import type { JSX } from "@solidjs/web";
import { createSignal, onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { createConversationController } from "../src/features/conversation/Conversation";
import { ConversationView } from "../src/features/conversation/ConversationView";
import { ConversationControllerProvider } from "../src/features/conversation/conversation-controller-context";
import { CONVERSATION_STORY_ARGS, StoryAppProviders, StoryScopedProviders } from "./conversation-story-support";
import { STORY_AGENTS } from "./fixtures";
import { createMockMarion } from "./mock-marion";

const NOW = Date.now();
const AGENT_ID = STORY_AGENTS[0]?.id ?? "agent-story";

function at(minutes: number): string {
  return new Date(NOW + minutes * 60_000).toISOString();
}

const BASE: Mission = {
  id: "mission-story",
  agentId: AGENT_ID,
  objective: "Ship the phone pairing fix: tests green, build signed and the release notes ready for the morning.",
  criteria: [
    {
      id: "c-1",
      text: "Every phone test passes",
      evidence: "bun run test:desktop -- src/phone: 47 passed, 0 failed",
      closedAt: at(-90),
    },
    {
      id: "c-2",
      text: "Signed build is in .marion-build/release",
      evidence: null,
      closedAt: null,
    },
    { id: "c-3", text: "Release notes list each visible change", evidence: null, closedAt: null },
  ],
  deadline: at(6 * 60 + 25),
  budget: { kind: "tokens", limit: 3_000_000 },
  state: "running",
  proposedBy: "owner",
  createdAt: at(-150),
  updatedAt: at(-5),
  startedAt: at(-140),
  endedAt: null,
  spent: { tokens: 812_400, planPercent: 0 },
  turns: 7,
  turnsWithoutProgress: 1,
  nextTurnAt: at(2),
  ending: null,
  blockedReason: null,
  lastNote: "Fixed the reconnect test.",
};

const BLOCKED: Mission = {
  ...BASE,
  id: "mission-blocked",
  state: "blocked",
  nextTurnAt: null,
  turnsWithoutProgress: 3,
  blockedReason: "The signing key needs your Touch ID. I cannot sign the build without it.",
};

const DONE: Mission = {
  ...BASE,
  id: "mission-done",
  state: "done",
  nextTurnAt: null,
  endedAt: at(-2),
  turns: 11,
  criteria: BASE.criteria.map((criterion, index) => ({
    ...criterion,
    evidence:
      criterion.evidence ??
      (index === 1 ? "release/Marion-Agent-2.4.1.dmg, codesign verified" : "CHANGELOG.md: 6 bullets"),
    closedAt: criterion.closedAt ?? at(-10),
  })),
};

const OUT_OF_TIME: Mission = {
  ...BASE,
  id: "mission-out-of-time",
  state: "out-of-time",
  deadline: at(-30),
  nextTurnAt: null,
  endedAt: at(-28),
  ending: "out-of-time",
};

const PROPOSED: Mission = {
  ...BASE,
  id: "mission-proposed",
  state: "draft",
  proposedBy: "agent",
  budget: { kind: "plan-percent", limit: 25 },
  spent: { tokens: 0, planPercent: 0 },
  turns: 0,
  turnsWithoutProgress: 0,
  startedAt: null,
  nextTurnAt: null,
  lastNote: null,
  criteria: BASE.criteria.map((criterion) => ({ ...criterion, evidence: null, closedAt: null })),
};

function Frame(props: { children: JSX.Element }) {
  return <div style={{ padding: "24px 16px", "max-width": "560px" }}>{props.children}</div>;
}

function CardStory(props: { mission: Mission }) {
  const [mission, setMission] = createSignal(props.mission);
  return (
    <Frame>
      <MissionCard
        mission={mission()}
        now={NOW}
        onAction={(action) =>
          setMission((current) => ({
            ...current,
            state: action === "pause" ? "paused" : action === "stop" ? "stopped" : "running",
          }))
        }
        onAnswer={() => setMission((current) => ({ ...current, state: "running", blockedReason: null }))}
        onOpen={() => undefined}
      />
    </Frame>
  );
}

function PanelStory(props: { missions: Mission[]; editing?: MissionEditTarget | null }) {
  const [editing, setEditing] = createSignal<MissionEditTarget | null>(props.editing ?? null);
  return (
    <Frame>
      <MissionPanel
        missions={props.missions}
        loading={false}
        now={NOW}
        busyId={null}
        error={null}
        editing={editing()}
        onEdit={setEditing}
        onSave={() => setEditing(null)}
        onAction={() => undefined}
        onAnswer={() => undefined}
        onDelete={() => undefined}
      />
    </Frame>
  );
}

function ChatStory(props: { mission: Mission }) {
  const previousApi = window.marion;
  const mock = createMockMarion({ missions: [props.mission] });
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
            <ConversationView {...CONVERSATION_STORY_ARGS} />
          </StoryScopedProviders>
        </ConversationControllerProvider>
      </StoryAppProviders>
    </div>
  );
}

const meta = {
  title: "Missions/Mission",
  component: CardStory,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof CardStory>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Running: Story = { args: { mission: BASE } };
export const Blocked: Story = { args: { mission: BLOCKED } };
export const Done: Story = { args: { mission: DONE } };
export const OutOfTime: Story = { args: { mission: OUT_OF_TIME } };
export const ProposedByBot: Story = { args: { mission: PROPOSED } };

export const AgentPage: Story = {
  args: { mission: BASE },
  render: () => <PanelStory missions={[BASE, PROPOSED, DONE]} />,
};

export const Editor: Story = {
  args: { mission: BASE },
  render: () => (
    <Frame>
      <MissionEditor mission={BASE} now={NOW} onSave={() => undefined} onCancel={() => undefined} />
    </Frame>
  ),
};

export const NewMission: Story = {
  args: { mission: BASE },
  render: () => <PanelStory missions={[]} editing={{ mission: null }} />,
};

export const InChatRunning: Story = {
  args: { mission: BASE },
  render: () => <ChatStory mission={BASE} />,
};

export const InChatBlocked: Story = {
  args: { mission: BLOCKED },
  render: () => <ChatStory mission={BLOCKED} />,
};
