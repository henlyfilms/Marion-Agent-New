import type { QueueDelivery } from "@marion/contracts/ipc";
import { QueuePanel } from "@marion/ui/features/conversation/QueuePanel";
import { createSignal, untrack } from "solid-js";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { STORY_AGENTS } from "./fixtures";

function queued(position: number, text: string, held = false): QueueDelivery {
  return {
    id: `queued-${position}`,
    messageId: `message-${position}`,
    recipientAgentId: "agent-story",
    sender: { kind: "user" },
    text,
    attachments: [],
    replyToMessageId: null,
    status: "queued",
    position,
    turnId: null,
    error: null,
    createdAt: `2026-10-16T10:1${position}:00.000Z`,
    ...(held ? { held } : {}),
  };
}

const TEXTS = ["Add the price table to the launch post.", "Then send me the short version for the newsletter."];

const meta = {
  title: "Conversation/QueuePanel",
  component: QueuePanel,
  args: {
    deliveries: TEXTS.map((text, index) => queued(index + 1, text)),
    agents: STORY_AGENTS,
    canSteer: true,
    onSteer: fn(),
    onRunAsTask: fn(),
    onCancel: fn(),
    onEdit: fn(),
    onReorder: fn(),
    onSetPaused: fn(),
  },
  render: (args) => {
    const [deliveries, setDeliveries] = createSignal(untrack(() => args.deliveries));
    return (
      <div style="max-width: 640px; padding: 24px">
        <QueuePanel
          {...args}
          deliveries={deliveries()}
          onSetPaused={(paused, deliveryId) => {
            args.onSetPaused?.(paused, deliveryId);
            setDeliveries((current) =>
              current.map((delivery) =>
                deliveryId === undefined || delivery.id === deliveryId ? { ...delivery, held: paused } : delivery,
              ),
            );
          }}
        />
      </div>
    );
  },
  parameters: { a11y: { test: "error" } },
} satisfies Meta<typeof QueuePanel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Waiting: Story = {};

export const Paused: Story = {
  args: { deliveries: TEXTS.map((text, index) => queued(index + 1, text, true)), canSteer: false },
};

export const PausedWhileWorking: Story = {
  args: { deliveries: TEXTS.map((text, index) => queued(index + 1, text, true)) },
};

export const NeedsSignIn: Story = {
  args: { canSteer: false, hold: { reason: "sign-in", provider: "claude" } },
};
