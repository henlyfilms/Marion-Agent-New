import type { AvatarColor } from "@marion/contracts/ipc";
import { serializeSelectionInstruction } from "@marion/contracts/selection-instruction";
import type { AgentMessage } from "@marion/ui/data";
import { ChatMessageRow } from "@marion/ui/features/conversation/ChatMessageRow";
import { CHAT_BUBBLE_STYLES, ownMessageAuthor } from "@marion/ui/features/conversation/own-bubble";
import { CHAT_COLOR_PRESETS } from "@marion/ui/features/settings/ChatColorPicker";
import { For } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { STORY_AGENTS, STORY_ATTACHMENTS } from "./fixtures";

const AGENT_BODY = [
  "I ran `bun run check` and read [the release guide](https://example.com/docs).",
  "",
  "> The tag waits for a green build.",
  "",
  "| Step | Owner |",
  "| --- | --- |",
  "| Tag `v0.47.0` | Build |",
  "| Notes | Chief |",
  "",
  "```bash",
  "bun run check",
  "```",
].join("\n");

const OWN_BODY = ["Run `bun run check` again, then tag it.", "", "```ts", "const tag = 'v0.47.0';", "```"].join("\n");

const COLORS: readonly (AvatarColor | undefined)[] = [undefined, "#e5a50a", "#4699fe", "#f75d59"];

function agentMessage(index: number): AgentMessage {
  return {
    id: `chat-color-agent-${index}`,
    author: "agent",
    body: AGENT_BODY,
    time: "10:02",
    kind: "text",
    attachments: STORY_ATTACHMENTS.slice(0, 1),
  };
}

function ownMessage(index: number): AgentMessage {
  return { id: `chat-color-own-${index}`, author: "you", body: OWN_BODY, time: "10:03", kind: "text" };
}

function memberMessage(index: number): AgentMessage {
  return { id: `chat-color-member-${index}`, author: "you", body: OWN_BODY, time: "10:04", kind: "text" };
}

const callbacks = { onSelectAgent: fn(), onOpenLink: fn(), onPreview: fn(), onAttachmentAction: fn() };

const meta = {
  title: "Conversation/ChatColors",
  parameters: { layout: "padded" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

export const TintedContent: Story = {
  render: () => (
    <main class="foundation-story">
      <For each={COLORS}>
        {(color, index) => {
          const [agent] = STORY_AGENTS.slice(0, 1).map((profile) => ({ ...profile, chatColor: color }));
          return (
            <>
              <ChatMessageRow
                message={agentMessage(index())}
                author={{ kind: "agent", name: "Chief", agent }}
                agents={STORY_AGENTS}
                {...callbacks}
              />
              <ChatMessageRow
                message={ownMessage(index())}
                author={{ kind: "you", name: "You", chatColor: color }}
                agents={STORY_AGENTS}
                {...callbacks}
              />
              <ChatMessageRow
                message={memberMessage(index())}
                author={{ kind: "member", name: "Ada", chatColor: color }}
                agents={STORY_AGENTS}
                {...callbacks}
              />
            </>
          );
        }}
      </For>
    </main>
  ),
};

export const Presets: Story = {
  render: () => (
    <main class="foundation-story" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0 24px">
      <For each={CHAT_COLOR_PRESETS}>
        {(preset) => (
          <ChatMessageRow
            message={{
              id: `preset-${preset.value}`,
              author: "you",
              body: `${preset.value} with \`code\``,
              time: "10:03",
              kind: "text",
            }}
            author={{ kind: "you", name: "You", chatColor: preset.value }}
            agents={STORY_AGENTS}
            {...callbacks}
          />
        )}
      </For>
    </main>
  ),
};

export const BubbleStyles: Story = {
  render: () => (
    <main class="foundation-story" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 0 24px">
      <For each={CHAT_BUBBLE_STYLES}>
        {(style) => (
          <div>
            <For each={STORY_AGENTS}>
              {(agent) => (
                <ChatMessageRow
                  message={{
                    id: `bubble-style-${style}-${agent.id}`,
                    author: "you",
                    body: `${style} with ${agent.name}: \`code\` and **bold**`,
                    time: "10:03",
                    kind: "text",
                  }}
                  author={ownMessageAuthor({ name: "You", style, agent, chatColor: undefined })}
                  agents={STORY_AGENTS}
                  {...callbacks}
                />
              )}
            </For>
          </div>
        )}
      </For>
    </main>
  ),
};

export const SolidReplies: Story = {
  render: () => (
    <main class="foundation-story" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px">
      <For each={[undefined, ...CHAT_COLOR_PRESETS.map((preset) => preset.value)]}>
        {(chatColor, index) => (
          <ChatMessageRow
            message={{
              ...ownMessage(index()),
              replyToMessageId: agentMessage(index()).id,
              body: serializeSelectionInstruction("Run `bun run check` again, then tag it.", "report the result."),
            }}
            author={ownMessageAuthor({ name: "You", style: "solid", agent: undefined, chatColor })}
            agents={STORY_AGENTS}
            referencedMessage={{ ...agentMessage(index()), body: "Check `bun run check` and **report** the result." }}
            referencedAuthorName="Chief"
            {...callbacks}
          />
        )}
      </For>
    </main>
  ),
};
