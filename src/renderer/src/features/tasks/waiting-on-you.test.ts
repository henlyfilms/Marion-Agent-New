import type { AgentApproval, AgentTask } from "@marion/contracts/ipc";
import { describe, expect, it, vi } from "vitest";
import { attentionKey, type PendingAttentionPrompts } from "../agents/agent-runtime-snapshot";
import { collectWaitingOnYou, createApprovalDecisionGuard, formatWaitingBadgeCount } from "./waiting-on-you";

function makeApproval(overrides: Partial<AgentApproval> = {}): AgentApproval {
  return {
    requestId: "req-1",
    agentId: "kanye",
    threadId: "main-thread",
    turnId: "turn-1",
    kind: "command",
    command: "bun run test",
    cwd: "/repo",
    reason: "Run tests",
    grantRoot: null,
    permissions: null,
    ...overrides,
  };
}

describe("waiting-on-you", () => {
  it("collects main-chat approvals, prompts, and browser takeovers from one source of truth and updates live", () => {
    const agents = [
      { id: "kanye", name: "Kanye" },
      { id: "jensen", name: "Jensen" },
    ];
    const approval = makeApproval();
    const pendingPrompts: PendingAttentionPrompts = {
      [attentionKey("jensen", "t-2")]: {
        type: "prompt",
        agentId: "jensen",
        threadId: "t-2",
        turnId: "turn-2",
        requestId: "p-1",
        questions: [{ id: "q1", header: "Confirm", question: "Proceed?", isSecret: false, options: [] }],
      },
      [attentionKey("kanye", "t-3")]: {
        type: "browser-takeover-requested",
        request: {
          agentId: "kanye",
          threadId: "t-3",
          turnId: "turn-3",
          requestId: "b-1",
          tabId: "tab-1",
          reason: "sign-in-blocked",
        },
      },
    };

    const items = collectWaitingOnYou({ approvals: [approval], pendingPrompts, agents });
    expect(items).toHaveLength(3);
    expect(items.map((item) => item.kind)).toEqual(["approval", "answer", "takeover"]);
    expect(formatWaitingBadgeCount(items.length)).toBe("3");

    // Resolving approval in chat removes it immediately from the shared list.
    const afterResolve = collectWaitingOnYou({ approvals: [], pendingPrompts, agents });
    expect(afterResolve).toHaveLength(2);
    expect(formatWaitingBadgeCount(afterResolve.length)).toBe("2");
  });

  it("drops stale/orphaned waits for deleted agents or non-running tasks on restart", () => {
    const agents = [{ id: "kanye", name: "Kanye" }];
    const tasks: Pick<AgentTask, "id" | "agentId" | "threadId" | "state">[] = [
      { id: "task-done", agentId: "kanye", threadId: "finished-thread", state: "closed" },
      { id: "task-live", agentId: "kanye", threadId: "running-thread", state: "running" },
    ];
    const approvals = [
      makeApproval({ requestId: "stale-agent", agentId: "deleted-bot", threadId: "t-1" }),
      makeApproval({ requestId: "stale-task", agentId: "kanye", threadId: "finished-thread" }),
      makeApproval({ requestId: "live-task", agentId: "kanye", threadId: "running-thread" }),
    ];

    const items = collectWaitingOnYou({ approvals, pendingPrompts: {}, agents, tasks });
    expect(items).toHaveLength(1);
    expect(items[0]?.taskId).toBe("task-live");

    // Non-running task waits alone must never produce a ghost rail badge.
    const staleOnly = collectWaitingOnYou({
      approvals: [makeApproval({ requestId: "stale-task", agentId: "kanye", threadId: "finished-thread" })],
      pendingPrompts: {},
      agents,
      tasks,
    });
    expect(staleOnly).toEqual([]);
    expect(formatWaitingBadgeCount(staleOnly.length)).toBeNull();
  });

  it("hides badge at 0 and caps large counts at 99+", () => {
    expect(formatWaitingBadgeCount(0)).toBeNull();
    expect(formatWaitingBadgeCount(-3)).toBeNull();
    expect(formatWaitingBadgeCount(1)).toBe("1");
    expect(formatWaitingBadgeCount(99)).toBe("99");
    expect(formatWaitingBadgeCount(120)).toBe("99+");
  });

  it("prevents double-decision races for concurrent Approve/Decline clicks", async () => {
    const guard = createApprovalDecisionGuard();
    let resolveAction!: (value: boolean) => void;
    const action = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveAction = resolve;
        }),
    );

    const first = guard.run("kanye", "req-1", action);
    expect(guard.isBusy("kanye", "req-1")).toBe(true);
    const duplicate = await guard.run("kanye", "req-1", action);
    expect(duplicate).toBe(false);
    expect(action).toHaveBeenCalledTimes(1);

    resolveAction(true);
    expect(await first).toBe(true);
    expect(guard.isBusy("kanye", "req-1")).toBe(false);
  });
});
