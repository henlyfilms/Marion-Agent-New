import type { AgentApproval, AgentEvent } from "@openbot/contracts/ipc";
import { Effect, Exit, Fiber } from "effect";
import { describe, expect, it } from "vitest";
import type { AgentClient } from "../agent-client";
import type { AppServerRequest, RequestId } from "../protocol";
import { AttentionRegistry } from "./attention-registry";
import { changeMayStopTurn, OWNER_APPROVAL_REQUIRED_PARAM } from "./owner-approval-rules";

const AGENT = "agent-daniel";
const THREAD = "thread-1";
const TURN = "turn-1";

class FakeClient {
  readonly provider = "codex" as const;
  readonly running = true;
  readonly replies: Array<{ id: RequestId; result: unknown }> = [];
  start(): void {}
  stop() {
    return Effect.void;
  }
  request<T>(): Effect.Effect<T> {
    return Effect.die(new Error("not used"));
  }
  notify(): void {}
  respond(id: RequestId, result: unknown): void {
    this.replies.push({ id, result });
  }
  respondError(): void {}
  on(): this {
    return this;
  }
  once(): this {
    return this;
  }
  off(): this {
    return this;
  }
}

function registry(autoApprove: boolean) {
  const events: AgentEvent[] = [];
  const attention = new AttentionRegistry({
    conversation: {
      agentForThread: () => AGENT,
      publicThreadId: (_agentId, threadId) => threadId,
      emitConversation: () => undefined,
      ensureSnapshot: () => {
        throw new Error("not used");
      },
    },
    browser: {
      listTabs: () => [],
      toolCanUseTab: () => false,
      beginTakeover: () => Effect.void,
      endTakeover: () => undefined,
    },
    routines: { markNeedsAttention: () => undefined, markRunningForTurn: () => undefined, runsTurn: () => false },
    approvalAutomation: {
      autoApproves: () => autoApprove,
      set: () => Effect.succeed({ defaultAutoApprove: autoApprove, autoApproveOverrides: {} }),
    },
    ownerApprovalContext: () => ({ workspaceRoots: ["/Users/henly/Marion/agents/daniel"] }),
    emit: (event) => events.push(event),
    emitError: () => undefined,
    emitRuntimeSnapshot: () => undefined,
  });
  const client = new FakeClient();
  const agentClient: AgentClient = client;
  return { attention, client, agentClient, events };
}

function commandRequest(id: number, command: string, extra: Readonly<Record<string, boolean>> = {}): AppServerRequest {
  return {
    method: "item/commandExecution/requestApproval",
    id,
    params: { threadId: THREAD, turnId: TURN, command, cwd: "/Users/henly/Marion/agents/daniel", ...extra },
  };
}

function toolApproval(requestId: number): AgentApproval {
  return {
    requestId,
    agentId: AGENT,
    threadId: THREAD,
    turnId: TURN,
    kind: "permissions",
    command: null,
    cwd: null,
    reason: "MCP tool",
    grantRoot: null,
    permissions: null,
  };
}

function toolRequest(id: number, name: string): AppServerRequest {
  return {
    method: "item/tool/call",
    id,
    params: {
      threadId: THREAD,
      turnId: TURN,
      callId: `call-${id}`,
      namespace: "openbot",
      tool: "tool_call",
      arguments: { name, arguments: {} },
    },
  };
}

describe("always-ask actions for an agent with auto-approve", () => {
  it("accepts a plain command without a card", () => {
    const { attention, agentClient, client } = registry(true);
    attention.surfaceApproval(agentClient, commandRequest(1, "ls -la"), "command");
    expect(client.replies).toEqual([{ id: 1, result: { decision: "accept" } }]);
    expect(attention.pendingApproval(1)).toBeUndefined();
  });

  it.each(["git push origin main", "npm publish", "rm -rf ~/Documents", "osascript -e 'quit app \"Safari\"'"])(
    "holds %s for the owner",
    (command) => {
      const { attention, agentClient, client } = registry(true);
      attention.surfaceApproval(agentClient, commandRequest(2, command), "command");
      expect(client.replies).toEqual([]);
      expect(attention.pendingApproval(2)).toBeDefined();
      attention.answerGrantedRequests();
      expect(client.replies).toEqual([]);
    },
  );

  it("holds a command it cannot read", () => {
    const { attention, agentClient, client } = registry(true);
    attention.surfaceApproval(agentClient, commandRequest(3, "echo 'open quote"), "command");
    expect(client.replies).toEqual([]);
    expect(attention.pendingApproval(3)).toBeDefined();
  });

  it("follows the provider's explicit owner flag", () => {
    const { attention, agentClient, client } = registry(true);
    attention.surfaceApproval(
      agentClient,
      commandRequest(4, 'Bash {"command":"git push"}', { [OWNER_APPROVAL_REQUIRED_PARAM]: true }),
      "command",
    );
    attention.surfaceApproval(
      agentClient,
      commandRequest(5, 'Read {"file_path":"a\'b"}', { [OWNER_APPROVAL_REQUIRED_PARAM]: false }),
      "command",
    );
    expect(attention.pendingApproval(4)).toBeDefined();
    expect(client.replies).toEqual([{ id: 5, result: { decision: "accept" } }]);
  });

  it("holds an MCP send_email call and accepts a read call", async () => {
    const { attention, agentClient } = registry(true);
    const read = await Effect.runPromise(
      attention.awaitToolApproval(agentClient, toolRequest(6, "mcp__gmail__list_messages"), toolApproval(6)),
    );
    expect(read).toBe("accept");
    const fiber = Effect.runFork(
      attention.awaitToolApproval(agentClient, toolRequest(7, "mcp__gmail__send_email"), toolApproval(7)),
    );
    await Effect.runPromise(Effect.yieldNow);
    expect(attention.pendingApproval(7)).toBeDefined();
    attention.answerGrantedRequests();
    expect(attention.pendingApproval(7)).toBeDefined();
    await Effect.runPromise(attention.respondToApproval({ requestId: 7, decision: "decline" }));
    expect(await Effect.runPromise(Fiber.join(fiber))).toBe("decline");
  });
});

describe("approval decisions", () => {
  it("takes one decision and refuses a second answer", async () => {
    const { attention, agentClient, client } = registry(false);
    attention.surfaceApproval(agentClient, commandRequest(10, "touch a"), "command");
    const [first, second] = await Promise.all([
      Effect.runPromiseExit(attention.respondToApproval({ requestId: 10, decision: "accept" })),
      Effect.runPromiseExit(attention.respondToApproval({ requestId: 10, decision: "decline" })),
    ]);
    expect(Exit.isSuccess(first)).toBe(true);
    expect(Exit.isFailure(second)).toBe(true);
    expect(client.replies).toEqual([{ id: 10, result: { decision: "accept" } }]);
  });

  it("never accepts a declined, stopped or cleared approval", async () => {
    const { attention, agentClient, client } = registry(false);
    attention.surfaceApproval(agentClient, commandRequest(11, "touch a"), "command");
    await Effect.runPromise(attention.respondToApproval({ requestId: 11, decision: "decline" }));
    attention.surfaceApproval(agentClient, commandRequest(12, "touch b"), "command");
    attention.clearForTurn(THREAD, TURN, false);
    attention.surfaceApproval(agentClient, commandRequest(13, "touch c"), "command");
    attention.clearApprovals(agentClient);
    expect(client.replies.map((reply) => reply.id)).toEqual([11, 12, 13]);
    for (const reply of client.replies) expect(reply.result).toEqual({ decision: "decline" });
    const late = await Effect.runPromiseExit(attention.respondToApproval({ requestId: 12, decision: "accept" }));
    expect(Exit.isFailure(late)).toBe(true);
  });

  it("a stopped tool approval returns cancel, not accept", async () => {
    const { attention, agentClient } = registry(false);
    const fiber = Effect.runFork(
      attention.awaitToolApproval(agentClient, toolRequest(14, "mcp__drive__delete_file"), toolApproval(14)),
    );
    await Effect.runPromise(Effect.yieldNow);
    attention.clearForTurn(THREAD, TURN, false);
    expect(await Effect.runPromise(Fiber.join(fiber))).toBe("cancel");
  });
});

describe("what supersedes a pending approval", () => {
  it("a message to the agent does not answer or cancel an approval card", () => {
    const { attention, agentClient, client } = registry(false);
    attention.surfaceApproval(agentClient, commandRequest(20, "touch a"), "command");
    attention.releaseForUserMessage(AGENT, THREAD, TURN);
    attention.closeDetachedForUserMessage(AGENT, THREAD);
    attention.expireDetached(AGENT, THREAD);
    expect(attention.pendingApproval(20)).toBeDefined();
    expect(client.replies).toEqual([]);
    expect(attention.approvalPendingForTurn(AGENT, TURN)).toBe(true);
  });

  it("turning on auto-approve later does not accept an always-ask card", () => {
    const { attention, agentClient, client } = registry(true);
    attention.surfaceApproval(agentClient, commandRequest(21, "gh release create v1"), "command");
    attention.answerGrantedRequests();
    expect(attention.pendingApproval(21)).toBeDefined();
    expect(client.replies).toEqual([]);
  });
});

describe("channel task changes and a turn that waits for an approval", () => {
  it("a lead agent's task change does not stop a turn with a pending approval card", () => {
    const { attention, agentClient, client } = registry(false);
    attention.surfaceApproval(agentClient, commandRequest(30, "touch a"), "command");
    const waits = attention.approvalPendingForTurn(AGENT, TURN);
    expect(waits).toBe(true);
    expect(changeMayStopTurn("agent", waits)).toBe(false);
    expect(attention.pendingApproval(30)).toBeDefined();
    expect(client.replies).toEqual([]);
  });

  it("a lead agent's task change can stop a turn with no pending approval", () => {
    const { attention } = registry(false);
    expect(changeMayStopTurn("agent", attention.approvalPendingForTurn(AGENT, TURN))).toBe(true);
  });

  it("the owner's change can stop a turn that waits for an approval", () => {
    expect(changeMayStopTurn("owner", true)).toBe(true);
  });
});
