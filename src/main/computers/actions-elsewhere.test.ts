import { IPC_ENDPOINTS } from "@marion/contracts/ipc";
import type { PhoneValue } from "@marion/contracts/phone-wire";
import { beforeEach, expect, it } from "vitest";
import { type CallComputer, performCriticalActionElsewhere, sendFromDockElsewhere } from "./actions-elsewhere";

const { agent } = IPC_ENDPOINTS;
const calls: [string, string, PhoneValue][] = [];
const call: CallComputer = async (computerId, channel, payload) => {
  calls.push([computerId, channel, payload]);
  return { id: "thread-1" };
};

beforeEach(() => {
  calls.length = 0;
});

it("answers a bot on the computer where it lives", async () => {
  await performCriticalActionElsewhere(call, {
    type: "respond-approval",
    serverId: "laptop",
    agentId: "a",
    requestId: "r",
    decision: "decline",
  });
  await performCriticalActionElsewhere(call, { type: "stop-agent", serverId: "laptop", agentId: "a", turnId: "t" });
  expect(calls).toEqual([
    [
      "laptop",
      agent.respondToApproval.channel,
      { serverId: "local", payload: { requestId: "r", decision: "decline" } },
    ],
    ["laptop", agent.interrupt.channel, { serverId: "local", payload: { agentId: "a", turnId: "t" } }],
  ]);
});

it("sends from the dock to the computer of the bot, and names the thread that it started", async () => {
  const base = { serverId: "laptop", text: "Hi", clientMessageId: "m" };
  expect(await sendFromDockElsewhere(call, { type: "start-thread", agentId: "a", ...base })).toBe("thread-1");
  expect(await sendFromDockElsewhere(call, { type: "send", seat: { kind: "channel", id: "c" }, ...base })).toBeNull();
  expect(calls.map(([, channel]) => channel)).toEqual([agent.startTask.channel, agent.channelCommand.channel]);
});
