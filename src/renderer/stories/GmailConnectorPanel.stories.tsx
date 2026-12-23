import { EMPTY_GMAIL_STATUS, type GmailAccount, type GmailConnectorStatus } from "@marion/contracts/ipc";
import { GmailConnectorPanel } from "@marion/ui/features/settings/GmailConnectorPanel";
import { fn } from "storybook/test";
import type { Meta, StoryObj } from "storybook-solidjs-vite";
import { SettledArgs } from "./settled-args";

const meta = {
  title: "Settings/GmailConnectorPanel",
  component: GmailConnectorPanel,
  parameters: { layout: "padded", a11y: { test: "error" } },
  render: (args) => <SettledArgs>{() => <GmailConnectorPanel {...args} />}</SettledArgs>,
} satisfies Meta<typeof GmailConnectorPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

const account = (id: string, state: GmailAccount["state"]): GmailAccount => ({
  id,
  address: `${id}@gmail.com`,
  state,
  checkedAt: state === "unread" ? null : "2026-12-22T09:30:00.000Z",
});

const args = (status: Partial<GmailConnectorStatus> = {}) => ({
  status: { ...EMPTY_GMAIL_STATUS, ...status },
  agents: [
    { id: "agent-ada", name: "Ada", avatarSeed: "ada", avatarHue: 215 as const, avatarUrl: null },
    { id: "agent-lin", name: "Lin", avatarSeed: "lin", avatarHue: 30 as const, avatarUrl: null },
  ],
  busy: false,
  onConnect: fn(async () => null),
  onDisconnect: fn(),
  onCheck: fn(),
  onAgentAccess: fn(),
  onOpenUrl: fn(),
  onRetry: fn(),
});

export const Empty: Story = { args: args() };

export const TwoAccounts: Story = {
  args: args({ accounts: [account("ada", "connected"), account("ada.studio", "connected")], agentIds: ["agent-ada"] }),
};

export const NeedsAttention: Story = {
  args: args({ accounts: [account("ada", "refused"), account("ada.studio", "unreachable")] }),
};

export const Full: Story = {
  args: args({ accounts: ["a", "b", "c", "d", "e"].map((id) => account(id, "unread")) }),
};

export const NoAgents: Story = { args: { ...args(), agents: [] } };

export const ReadFailed: Story = {
  args: { ...args(), statusError: "Marion Agent could not read the state of this connection." },
};

export const Narrow: Story = {
  args: args({ accounts: [account("a.very.long.address.for.a.narrow.window", "refused")], agentIds: ["agent-lin"] }),
  render: (props) => (
    <div style={{ width: "340px" }}>
      <SettledArgs>{() => <GmailConnectorPanel {...props} />}</SettledArgs>
    </div>
  ),
};
