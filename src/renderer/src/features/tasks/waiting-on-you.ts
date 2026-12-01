import type { AgentApproval, AgentTask } from "@marion/contracts/ipc";
import type { AgentProfile } from "@marion/ui/data";
import { attentionKey, type PendingAttentionPrompts } from "../agents/agent-runtime-snapshot";

export type WaitingOnYouKind = "approval" | "answer" | "takeover";

export interface WaitingOnYouItem {
  readonly id: string;
  readonly kind: WaitingOnYouKind;
  readonly agentId: string;
  readonly threadId: string | null;
  readonly taskId: string | null;
  readonly title: string;
  readonly approval?: AgentApproval | undefined;
}

export interface CollectWaitingOnYouInput {
  readonly approvals: readonly AgentApproval[];
  readonly pendingPrompts: PendingAttentionPrompts;
  readonly agents: readonly Pick<AgentProfile, "id" | "name">[];
  readonly tasks?: readonly Pick<AgentTask, "id" | "agentId" | "threadId" | "state">[] | undefined;
}

function approvalSummary(approval: AgentApproval): string {
  const detail = approval.reason?.trim() || approval.command?.trim();
  if (detail) return detail;
  if (approval.kind === "file-change") return "File change approval";
  if (approval.kind === "permissions") return "Permission approval";
  return "Command approval";
}

function promptSummary(event: NonNullable<PendingAttentionPrompts[string]>): string {
  if (event.type === "browser-takeover-requested") {
    return event.request.reason === "sign-in-blocked" ? "Browser sign-in needed" : "Browser needs you";
  }
  const firstQuestion = event.questions[0]?.question?.trim();
  if (firstQuestion) return firstQuestion;
  return "Waiting for your answer";
}

/**
 * Collects every live item currently waiting on the user (approvals, prompts/questions,
 * and browser takeovers) from the shared turns state. Drops stale/orphaned waits whose
 * agent no longer exists or whose task is no longer running.
 */
export function collectWaitingOnYou(input: CollectWaitingOnYouInput): WaitingOnYouItem[] {
  const liveAgents = new Set(input.agents.map((agent) => agent.id));
  const tasksByThread = new Map<string, Pick<AgentTask, "id" | "agentId" | "threadId" | "state">>();
  for (const task of input.tasks ?? []) {
    tasksByThread.set(attentionKey(task.agentId, task.threadId), task);
  }

  const seen = new Set<string>();
  const items: WaitingOnYouItem[] = [];

  const resolveTask = (agentId: string, threadId: string | null): { stale: boolean; taskId: string | null } => {
    if (!threadId) return { stale: false, taskId: null };
    const task = tasksByThread.get(attentionKey(agentId, threadId));
    if (!task) return { stale: false, taskId: null };
    return { stale: task.state !== "running", taskId: task.id };
  };

  for (const approval of input.approvals) {
    if (!liveAgents.has(approval.agentId)) continue;
    const { stale, taskId } = resolveTask(approval.agentId, approval.threadId);
    if (stale) continue;
    const id = `approval:${approval.agentId}:${String(approval.requestId)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      kind: "approval",
      agentId: approval.agentId,
      threadId: approval.threadId,
      taskId,
      title: approvalSummary(approval),
      approval,
    });
  }

  for (const event of Object.values(input.pendingPrompts)) {
    if (!event) continue;
    if (event.type === "browser-takeover-requested") {
      const { agentId, threadId, requestId } = event.request;
      if (!liveAgents.has(agentId)) continue;
      const { stale, taskId } = resolveTask(agentId, threadId);
      if (stale) continue;
      const id = `takeover:${agentId}:${String(requestId)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      items.push({
        id,
        kind: "takeover",
        agentId,
        threadId,
        taskId,
        title: promptSummary(event),
      });
      continue;
    }

    if (!liveAgents.has(event.agentId)) continue;
    const { stale, taskId } = resolveTask(event.agentId, event.threadId);
    if (stale) continue;
    const id = `prompt:${event.agentId}:${event.threadId ?? ""}:${String(event.requestId)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({
      id,
      kind: "answer",
      agentId: event.agentId,
      threadId: event.threadId,
      taskId,
      title: promptSummary(event),
    });
  }

  return items;
}

export function formatWaitingBadgeCount(count: number): string | null {
  if (!Number.isFinite(count) || count <= 0) return null;
  return count > 99 ? "99+" : String(Math.floor(count));
}

/**
 * Single-flight guard preventing double-decision races when the user clicks
 * Approve/Decline twice or simultaneously from Chat and Tasks.
 */
export function createApprovalDecisionGuard() {
  const inFlight = new Set<string>();
  return {
    isBusy(agentId: string, requestId: string | number): boolean {
      return inFlight.has(`${agentId}:${String(requestId)}`);
    },
    async run(agentId: string, requestId: string | number, action: () => Promise<boolean>): Promise<boolean> {
      const key = `${agentId}:${String(requestId)}`;
      if (inFlight.has(key)) return false;
      inFlight.add(key);
      try {
        return await action();
      } finally {
        inFlight.delete(key);
      }
    },
  };
}
