import {
  type ConversationMessage,
  type ConversationTurnTrace,
  LOCAL_SERVER_ID,
  type QueueDelivery,
} from "@marion/contracts/ipc";
import { onCleanup } from "solid-js";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { App } from "../src/App";
import { MarionPlayground } from "../src/preview/MarionPlayground";
import { createMockMarion, type MockMarionControls } from "../src/preview/mock-marion";

const meta = {
  title: "Conversation/Work cards in chat",
  component: App,
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof App>;

export default meta;
type Story = StoryObj<typeof meta>;

const AGENT_ID = "chief";
const TURN_ID = "story-work-card-turn";
const ANSWER_ID = "story-work-card-answer";
const ANSWER =
  "I checked the release notes and the open pull requests. The launch plan has three milestones: freeze the scope on Monday, run the beta with ten customers on Wednesday, and ship on Friday after the last review. Each milestone has one owner and one next action.";
const PROGRESS = [
  "Reading the release notes…",
  "Searching its memories…",
  "Searched its memories: 2 found",
  "Gathering the relevant information…",
  "Reviewing the information I gathered…",
];

interface TurnScript {
  coldLoadMs?: number;
  progress?: readonly string[];
  stepEveryMs?: number;
  chunkEveryMs: number;
  finish: boolean;
  style?: "natural" | "classic";
}

function chunksOf(text: string): string[] {
  return text.match(/\S+\s*/gu) ?? [];
}

function traceOf(steps: readonly string[], startedAt: number, endedAt: number): ConversationTurnTrace {
  const span = (endedAt - startedAt) / (steps.length + 1);
  return {
    startedAt: new Date(startedAt).toISOString(),
    endedAt: new Date(endedAt).toISOString(),
    provider: "claude",
    model: "claude-opus-5-5",
    effort: "medium",
    steps: steps.map((text, index) => ({
      id: `${TURN_ID}:step:${index}`,
      kind: "tool",
      text,
      startedAt: new Date(startedAt + span * index).toISOString(),
      endedAt: new Date(startedAt + span * (index + 1)).toISOString(),
    })),
  };
}

function runScript(mock: MockMarionControls, script: TurnScript): () => void {
  const timers = new Set<number>();
  const later = (ms: number, run: () => void) => {
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      run();
    }, ms);
    timers.add(timer);
  };
  const threadId = mock.readConversationSnapshot(AGENT_ID).threadId ?? `thread-${AGENT_ID}`;
  const startedAt = Date.now();
  const user: ConversationMessage = {
    id: `${TURN_ID}:user`,
    turnId: TURN_ID,
    author: "user",
    source: "user",
    text: "Turn the latest release notes into a short launch plan.",
    createdAt: new Date(startedAt).toISOString(),
    status: "completed",
  };
  const delivery: QueueDelivery = {
    id: `${TURN_ID}:delivery`,
    messageId: user.id,
    recipientAgentId: AGENT_ID,
    sender: { kind: "user" },
    text: user.text,
    attachments: [],
    replyToMessageId: null,
    status: "running",
    position: null,
    turnId: TURN_ID,
    error: null,
    createdAt: user.createdAt,
  };
  mock.updateConversationSnapshot(AGENT_ID, (snapshot) => {
    snapshot.activeTurnId = TURN_ID;
    snapshot.messages = [...snapshot.messages, user];
  });
  mock.setQueueSnapshot(AGENT_ID, [delivery]);
  mock.emitAgentEvent({ type: "turn-started", agentId: AGENT_ID, threadId, turnId: TURN_ID });
  const progress = script.progress ?? [];
  const stream = () => {
    const chunks = chunksOf(ANSWER);
    let index = 0;
    let step = 0;
    const next = () => {
      if (step < progress.length && index % Math.max(1, Math.floor(chunks.length / progress.length)) === 0) {
        mock.emitAgentEvent({
          type: "turn-progress",
          agentId: AGENT_ID,
          threadId,
          turnId: TURN_ID,
          detail: progress[step] ?? "",
        });
        step += 1;
      }
      if (index >= chunks.length) {
        if (script.finish) finish();
        return;
      }
      index += 1;
      const text = chunks.slice(0, index).join("");
      mock.updateConversationSnapshot(AGENT_ID, (snapshot) => {
        snapshot.messages = [
          ...snapshot.messages.filter((message) => message.id !== ANSWER_ID),
          {
            id: ANSWER_ID,
            turnId: TURN_ID,
            author: "assistant",
            source: "assistant",
            itemType: "final_answer",
            text,
            createdAt: new Date(startedAt).toISOString(),
            status: "streaming",
          },
        ];
      });
      later(script.chunkEveryMs, next);
    };
    next();
  };
  const finish = () => {
    const endedAt = Date.now();
    mock.updateConversationSnapshot(AGENT_ID, (snapshot) => {
      snapshot.activeTurnId = null;
      snapshot.messages = [
        ...snapshot.messages.filter((message) => message.id !== ANSWER_ID),
        {
          id: ANSWER_ID,
          turnId: TURN_ID,
          author: "assistant",
          source: "assistant",
          itemType: "final_answer",
          text: ANSWER,
          createdAt: new Date(endedAt).toISOString(),
          status: "completed",
          ...(progress.length > 0 ? { trace: traceOf(progress, startedAt, endedAt) } : {}),
        },
      ];
    });
    mock.setQueueSnapshot(AGENT_ID, []);
    mock.emitAgentEvent({ type: "turn-completed", agentId: AGENT_ID, threadId, turnId: TURN_ID, status: "completed" });
  };
  if (script.coldLoadMs !== undefined) {
    mock.emitAgentEvent({ type: "turn-model-loading", agentId: AGENT_ID, threadId, turnId: TURN_ID, loading: true });
    later(script.coldLoadMs, stream);
  } else stream();
  return () => {
    for (const timer of timers) window.clearTimeout(timer);
    timers.clear();
  };
}

function ScriptedTurn(props: { script: TurnScript }) {
  let stop: () => void = () => undefined;
  let start: number | undefined;
  onCleanup(() => {
    if (start !== undefined) window.clearTimeout(start);
    stop();
  });
  return (
    <MarionPlayground
      dependencies={{
        createMock: (options) => {
          const mock = createMockMarion(options);
          if (props.script.style)
            void mock.api.hostAdmin.setPersonality({ responseStyle: props.script.style }, LOCAL_SERVER_ID);
          const subscribe = mock.api.agent.onEvent;
          mock.api.agent.onEvent = (listener) => {
            const unsubscribe = subscribe(listener);
            start ??= window.setTimeout(() => {
              stop = runScript(mock, props.script);
            }, 600);
            return unsubscribe;
          };
          return mock;
        },
        renderApp: () => <App />,
      }}
    />
  );
}

export const StepFreeStreaming: Story = {
  render: () => <ScriptedTurn script={{ chunkEveryMs: 220, finish: false }} />,
};

export const ColdLocalModelLoad: Story = {
  render: () => <ScriptedTurn script={{ coldLoadMs: 60_000, chunkEveryMs: 220, finish: false }} />,
};

export const RapidStreamingBurst: Story = {
  render: () => <ScriptedTurn script={{ progress: PROGRESS, chunkEveryMs: 16, finish: false }} />,
};

export const FinishedReporterTurn: Story = {
  render: () => <ScriptedTurn script={{ progress: PROGRESS, chunkEveryMs: 8, finish: true }} />,
};

export const ClassicStreamingWithSteps: Story = {
  render: () => <ScriptedTurn script={{ progress: PROGRESS, chunkEveryMs: 30, finish: false, style: "classic" }} />,
};

export const ClassicStepFreeStreaming: Story = {
  render: () => <ScriptedTurn script={{ chunkEveryMs: 60, finish: true, style: "classic" }} />,
};
