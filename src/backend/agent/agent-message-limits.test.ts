import { describe, expect, it } from "vitest";
import {
  AGENT_MESSAGE_HOP_LIMIT,
  AGENT_PAIR_MESSAGE_LIMIT,
  AGENT_PAIR_WINDOW_MS,
  AgentMessageLimits,
} from "./agent-message-limits";

describe("AgentMessageLimits", () => {
  it("refuses a message to the sender itself", () => {
    expect(new AgentMessageLimits().check("a", ["b", "a"], 1)).toEqual({ reason: "self" });
  });

  it("starts a chain at hop 1 for an owner or routine message", () => {
    const limits = new AgentMessageLimits();
    expect(limits.nextHop([])).toBe(1);
    expect(limits.nextHop([{ messageId: "m-owner", fromAgent: false }])).toBe(1);
  });

  it("refuses the ninth hop of one chain", () => {
    const limits = new AgentMessageLimits();
    let trigger = { messageId: "m-owner", fromAgent: false };
    const agents = ["a", "b"];
    for (let step = 0; step < AGENT_MESSAGE_HOP_LIMIT; step += 1) {
      const hop = limits.nextHop([trigger]);
      expect(hop).toBe(step + 1);
      const sender = agents[step % 2] ?? "a";
      const recipient = agents[(step + 1) % 2] ?? "b";
      expect(limits.check(sender, [recipient], hop)).toBeNull();
      limits.record(sender, [recipient], `m-${step}`, hop);
      trigger = { messageId: `m-${step}`, fromAgent: true };
    }
    const next = limits.nextHop([trigger]);
    expect(next).toBe(AGENT_MESSAGE_HOP_LIMIT + 1);
    expect(limits.check("a", ["b"], next)).toEqual({ reason: "hops", hops: AGENT_MESSAGE_HOP_LIMIT });
  });

  it("counts both directions of a pair and forgets them after the window", () => {
    let now = 1_000_000;
    const limits = new AgentMessageLimits(() => now);
    for (let index = 0; index < AGENT_PAIR_MESSAGE_LIMIT; index += 1) {
      const [sender, recipient] = index % 2 === 0 ? ["a", "b"] : ["b", "a"];
      expect(limits.check(sender ?? "a", [recipient ?? "b"], 1)).toBeNull();
      limits.record(sender ?? "a", [recipient ?? "b"], `m-${index}`, 1);
      now += 1_000;
    }
    expect(limits.check("a", ["b"], 1)).toEqual({ reason: "pair-rate", recipientAgentId: "b" });
    expect(limits.check("a", ["c"], 1)).toBeNull();
    now += AGENT_PAIR_WINDOW_MS;
    expect(limits.check("a", ["b"], 1)).toBeNull();
  });

  it("takes the longest chain when a turn handles several agent messages", () => {
    const limits = new AgentMessageLimits();
    limits.record("a", ["b"], "short", 1);
    limits.record("c", ["b"], "long", 5);
    expect(
      limits.nextHop([
        { messageId: "short", fromAgent: true },
        { messageId: "long", fromAgent: true },
      ]),
    ).toBe(6);
  });
  it("keeps a lead at the hop of its own request when results come back", () => {
    const limits = new AgentMessageLimits();
    let trigger = { messageId: "m-owner", fromAgent: false };
    for (let round = 0; round < 12; round += 1) {
      const hop = limits.nextHop([trigger]);
      expect(hop).toBe(1);
      expect(limits.check("lead", ["worker"], hop)).toBeNull();
      limits.record("lead", ["worker"], `request-${round}`, hop);
      limits.record("worker", ["lead"], `result-${round}`, limits.resultHop(`request-${round}`));
      trigger = { messageId: `result-${round}`, fromAgent: true };
    }
  });

  it("still counts a chain that forwards work from agent to agent", () => {
    const limits = new AgentMessageLimits();
    limits.record("a", ["b"], "forward-1", 1);
    limits.record("b", ["c"], "forward-2", limits.nextHop([{ messageId: "forward-1", fromAgent: true }]));
    limits.record("c", ["b"], "result-2", limits.resultHop("forward-2"));
    expect(limits.nextHop([{ messageId: "result-2", fromAgent: true }])).toBe(2);
    limits.record("b", ["a"], "result-1", limits.resultHop("forward-1"));
    expect(limits.nextHop([{ messageId: "result-1", fromAgent: true }])).toBe(1);
  });
});
