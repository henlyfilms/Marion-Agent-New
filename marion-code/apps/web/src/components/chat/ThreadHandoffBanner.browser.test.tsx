import { EnvironmentId, ThreadId } from "@marion-code/contracts";
import { beforeEach, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  connected: [] as string[],
  managed: true,
  carry: vi.fn(),
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useConnectedEnvironmentIds: (() => mocks.connected) as never,
}));
vi.mock(import("~/state/chatMove"), async (original) => ({
  ...(await original()),
  carryTypedMessage: mocks.carry,
  readChatMoveEnd: (() => (mocks.managed ? { end: null } : null)) as never,
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  Navigate: ((props: { to: string }) => <p>{`Went to ${props.to}`}</p>) as never,
}));

import { render } from "../../../test/render";
import { ThreadHandoffFollower } from "./ThreadHandoffBanner";

const laptop = EnvironmentId.make("laptop");
const id = ThreadId.make("chat");
const follower = () => (
  <ThreadHandoffFollower
    shell={{
      environmentId: EnvironmentId.make("mac"),
      id,
      handoff: {
        handoffId: "move",
        state: "departed",
        environmentId: laptop,
        threadId: id,
        label: "Laptop",
      } as never,
    }}
  />
);

beforeEach(() => {
  mocks.connected = [];
  mocks.managed = true;
  mocks.carry.mockReset();
  mocks.carry.mockResolvedValue(true);
});

it("waits for a computer of the owner and opens the chat there once it answers", async () => {
  const screen = await render(follower());
  expect(screen.container.textContent).toBe("");
  expect(mocks.carry).toHaveBeenCalledWith(laptop, id);
  mocks.connected = [laptop];
  await screen.rerender(follower());
  await expect.element(screen.getByText("Went to /$environmentId/$threadId")).toBeInTheDocument();
});

it("reads a chat on another machine over its link", async () => {
  mocks.managed = false;
  const screen = await render(follower());
  await expect.element(screen.getByText(/^Went to \/linked\//u)).toBeInTheDocument();
});

it("carries again right before it leaves, and once more when the editor closes", async () => {
  const screen = await render(follower());
  expect(mocks.carry).toHaveBeenCalledTimes(1);
  mocks.connected = [laptop];
  await screen.rerender(follower());
  await expect.element(screen.getByText("Went to /$environmentId/$threadId")).toBeInTheDocument();
  const before = mocks.carry.mock.calls.length;
  expect(before).toBeGreaterThan(1);
  await screen.unmount();
  expect(mocks.carry).toHaveBeenCalledTimes(before + 1);
});

it("stays at the old copy while a message is still there", async () => {
  mocks.connected = [laptop];
  const carry = Promise.resolve(false);
  mocks.carry.mockReturnValue(carry);
  const screen = await render(follower());
  await carry;
  await screen.rerender(follower());
  expect(screen.container.textContent).toBe("");
});
