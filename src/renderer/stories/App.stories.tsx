import type { AgentEvent, MacStep, WorkflowNode } from "@marion/contracts/ipc";
import { onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { App } from "../src/App";
import { LEFT_PANEL_COLLAPSED_STORAGE_KEY, SERVER_VIEW_STORAGE_KEY } from "../src/layout-constants";
import { MarionPlayground } from "../src/preview/MarionPlayground";
import { createMockMarion, type MockMarionOptions } from "../src/preview/mock-marion";
import { UI_MODE_STORAGE_KEY, type UiMode } from "../src/ui-mode";
import { STORY_AGENT_STATUS, STORY_AGENT_SUMMARIES, STORY_APP_INFO } from "./fixtures";

const meta = {
  title: "App",
  component: App,
  parameters: {
    layout: "fullscreen",
  },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

function useStoredLayoutValue(key: string, value: string): void {
  const previous = window.localStorage.getItem(key);
  window.localStorage.setItem(key, value);
  onCleanup(() => {
    if (previous === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, previous);
  });
}

function SidebarStatePlayground(props: {
  compact: boolean;
  serverView?: "rail" | "menu";
  uiMode?: UiMode;
  options?: MockMarionOptions;
}) {
  useStoredLayoutValue(LEFT_PANEL_COLLAPSED_STORAGE_KEY, props.compact ? "true" : "false");
  if (props.uiMode) useStoredLayoutValue(UI_MODE_STORAGE_KEY, props.uiMode);
  if (props.serverView) useStoredLayoutValue(SERVER_VIEW_STORAGE_KEY, props.serverView);
  return <MarionPlayground options={props.options} />;
}

export const Playground: Story = {
  render: () => <MarionPlayground />,
};

export const ExpandedSidebar: Story = {
  render: () => <SidebarStatePlayground compact={false} />,
};

export const FullAccessOn: Story = {
  render: () => <SidebarStatePlayground compact={false} options={{ fullAccess: true }} />,
};

export const ServerRailView: Story = {
  render: () => <SidebarStatePlayground compact={false} serverView="rail" />,
};

const privateChatAgents = STORY_AGENT_SUMMARIES.map((agent, index) =>
  index === 1 ? { ...agent, privateChat: true } : agent,
);

export const PrivateChatAdvanced: Story = {
  render: () => <SidebarStatePlayground compact={false} uiMode="advanced" options={{ agents: privateChatAgents }} />,
};

export const PrivateChatSimple: Story = {
  render: () => <SidebarStatePlayground compact={false} uiMode="simple" options={{ agents: privateChatAgents }} />,
};

const macStep: MacStep = {
  id: "7f1c0c52-2c1a-4a53-9f0e-6d5b7a3f1c11",
  computerId: "computer-laptop",
  computerName: "Laptop",
  agentId: "agent-laptop",
  agentName: "Night Owl",
  command: "cd notes && xcodebuild -scheme Notes build\ncp -R build/Notes.app /Applications/\u202e# done",
  folder: "~/Projects",
  reason: "Only a Mac can build the Notes app.",
  state: "open",
};

export const MacStepSimple: Story = {
  render: () => <SidebarStatePlayground compact={false} uiMode="simple" options={{ macSteps: [macStep] }} />,
};

export const MacStepAdvanced: Story = {
  render: () => (
    <SidebarStatePlayground
      compact={false}
      uiMode="advanced"
      options={{ macSteps: [macStep, { ...macStep, id: "0b7de6a5-13a1-4a0b-8a5e-2f3f0d7c9b22", state: "changed" }] }}
    />
  ),
};

export const CompactSidebar: Story = {
  render: () => <SidebarStatePlayground compact={true} />,
};

export const LinuxWindow: Story = {
  render: () => (
    <SidebarStatePlayground compact={false} options={{ appInfo: { ...STORY_APP_INFO, platform: "linux" } }} />
  ),
};

function mediaStep(id: string, column: number, fields: WorkflowNode["fields"]): WorkflowNode {
  return { kind: "image", id, at: { x: column * 460, y: 0 }, fields };
}

export const CanvasMediaSteps: Story = {
  render: () => (
    <SidebarStatePlayground
      compact={false}
      options={{
        workflows: [
          {
            id: "launch-media",
            title: "Launch media",
            graph: {
              nodes: [
                mediaStep("poster", 0, {
                  media: "image",
                  model: "higgsfield-gpt_image_2_6",
                  prompt: "The product box on a white table, soft light, no text",
                  aspect: "4:3",
                }),
                mediaStep("teaser", 1, {
                  media: "video",
                  model: "higgsfield-seedance_2_0",
                  prompt: "A slow push-in on the product window at dusk, soft city sounds",
                  aspect: "21:9",
                  duration: 7,
                  resolution: "720p",
                }),
                mediaStep("clip", 2, {
                  media: "video",
                  model: "sunra-veo-3.1",
                  prompt: "A hand opens the box; the camera follows the lid",
                  aspect: "16:9",
                }),
                mediaStep("unboxing", 3, {
                  media: "video",
                  model: "higgsfield-kling4_0",
                  prompt: "The product turns slowly on a stand; the light moves across it",
                  aspect: "16:9",
                  duration: 12,
                }),
                mediaStep("banner", 4, {
                  media: "image",
                  model: "sunra-nano-banana-pro",
                  prompt: "A wide banner of the product on a city street at night",
                  aspect: "16:9",
                }),
              ],
              edges: [
                { id: "poster>teaser:image", from: "poster", to: "teaser", type: "image" },
                { id: "clip>unboxing:file", from: "clip", to: "unboxing", type: "file" },
              ],
              strokes: [],
            },
          },
        ],
      }}
    />
  ),
};

export const EmptyWorkspace: Story = {
  render: () => (
    <MarionPlayground
      options={{
        agents: [],
        browserTabs: [],
      }}
    />
  ),
};

export const Onboarding: Story = {
  render: () => (
    <MarionPlayground options={{ setupState: { completed: false, preferredProvider: null, preferredModel: null } }} />
  ),
};

export const AgentStarting: Story = {
  render: () => (
    <MarionPlayground
      options={{
        agentStatus: {
          ...STORY_AGENT_STATUS,
          phase: "starting",
          message: "Starting local agent CLIs…",
        },
        agents: STORY_AGENT_SUMMARIES.slice(0, 1),
      }}
    />
  ),
};

export const ProviderSignInRequired: Story = {
  render: () => (
    <MarionPlayground
      options={{
        agentStatus: {
          ...STORY_AGENT_STATUS,
          auth: { kind: "signed-out" },
          providers: STORY_AGENT_STATUS.providers?.map((provider) =>
            provider.id === "codex"
              ? {
                  ...provider,
                  state: "sign-in-required" as const,
                  email: null,
                  message: "Connect ChatGPT to continue.",
                }
              : provider,
          ),
        },
      }}
    />
  ),
};

const STORY_WAITING_EVENTS: AgentEvent[] = [
  {
    type: "prompt",
    requestId: "story-question",
    agentId: "research",
    threadId: "thread-research",
    turnId: "turn-research-wait",
    questions: [
      {
        id: "region",
        header: "Region",
        question: "Which region should we launch in first?",
        isSecret: false,
        options: [
          { label: "EU", description: "Start with the EU store." },
          { label: "US", description: "Start with the US store." },
        ],
      },
    ],
  },
  {
    type: "approval",
    approval: {
      requestId: "story-approval",
      agentId: "chief",
      threadId: "thread-chief",
      turnId: "turn-chief-wait",
      kind: "command",
      command: "bun run release:publish",
      cwd: null,
      reason: null,
      grantRoot: null,
      permissions: null,
    },
  },
  {
    type: "browser-takeover-requested",
    request: {
      requestId: "story-takeover",
      agentId: "sales",
      threadId: "thread-sales",
      turnId: "turn-sales-wait",
      tabId: "story-tab",
    },
  },
];

function WaitingForInputPlayground(props: { compact: boolean }) {
  useStoredLayoutValue(LEFT_PANEL_COLLAPSED_STORAGE_KEY, props.compact ? "true" : "false");
  return (
    <MarionPlayground
      dependencies={{
        createMock: (options) => {
          const mock = createMockMarion(options);
          const subscribe = mock.api.agent.onEvent;
          mock.api.agent.onEvent = (listener) => {
            const unsubscribe = subscribe(listener);
            queueMicrotask(() => {
              for (const event of STORY_WAITING_EVENTS) mock.emitAgentEvent(event);
            });
            return unsubscribe;
          };
          return mock;
        },
        renderApp: () => <App />,
      }}
    />
  );
}

export const AgentsWaitingForInput: Story = {
  render: () => <WaitingForInputPlayground compact={false} />,
};

export const CompactAgentsWaitingForInput: Story = {
  render: () => <WaitingForInputPlayground compact />,
};
