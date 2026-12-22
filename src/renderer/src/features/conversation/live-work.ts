import type { ConversationSubagent, ConversationWorkRun } from "@marion/contracts/ipc";
import type { AgentMessage, AgentMessagePlan } from "@marion/ui/data";
import type { AgentStep } from "@marion/ui/features/conversation/AgentSteps";
import type { ParallelWorker } from "@marion/ui/features/conversation/ParallelWorkPill";

const LIVE_LINE_LIMIT = 12;

export interface PlanProgress {
  done: number;
  total: number;
}

export function planProgress(plan: AgentMessagePlan | undefined): PlanProgress | null {
  if (!plan || plan.steps.length === 0) return null;
  return { done: plan.steps.filter((step) => step.status === "completed").length, total: plan.steps.length };
}

export function turnPlan(messages: readonly AgentMessage[], turnId: string | undefined): AgentMessagePlan | undefined {
  if (!turnId) return undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.kind === "plan" && message.turnId === turnId && message.plan) return message.plan;
  }
  return undefined;
}

export function turnStartedAt(messages: readonly AgentMessage[], turnId: string | undefined): number | null {
  if (!turnId) return null;
  let earliest: number | null = null;
  for (const message of messages) {
    if (message.turnId !== turnId || !message.createdAt) continue;
    const time = Date.parse(message.createdAt);
    if (Number.isFinite(time) && (earliest === null || time < earliest)) earliest = time;
  }
  return earliest;
}

export function liveStepLines(steps: readonly AgentStep[]): string[] {
  const lines: string[] = [];
  for (const step of steps) if (step.kind === "progress" && step.text.trim()) lines.push(step.text.trim());
  return lines.slice(-LIVE_LINE_LIMIT);
}

export interface ParallelWorkSource {
  worker: ParallelWorker;
  messageId: string;
  folder: string | null;
}

function subagentWorker(subagent: ConversationSubagent, messageId: string): ParallelWorkSource {
  return {
    messageId,
    folder: null,
    worker: {
      id: subagent.id,
      kind: "subagent",
      title: subagent.title,
      startedAt: subagent.startedAt,
      detail: subagent.steps.at(-1)?.text ?? null,
    },
  };
}

function builderWorker(run: ConversationWorkRun, messageId: string): ParallelWorkSource {
  const latest = run.activity?.findLast((entry) => entry.status === "running") ?? run.activity?.at(-1);
  return {
    messageId,
    folder: run.folder,
    worker: {
      id: run.id,
      kind: "builder",
      title: run.title,
      startedAt: run.startedAt,
      detail: run.waitingForOwner ?? latest?.detail ?? null,
      ...(run.marionCodeThreadId ? { threadId: run.marionCodeThreadId } : {}),
    },
  };
}

export function runningParallelWork(messages: readonly AgentMessage[]): ParallelWorkSource[] {
  const sources: ParallelWorkSource[] = [];
  const seen = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message) continue;
    const marker = message.actionMarker;
    if (
      marker?.kind === "work-run" &&
      marker.run.kind !== "council" &&
      marker.run.status === "running" &&
      !seen.has(marker.run.id)
    ) {
      seen.add(marker.run.id);
      sources.push(builderWorker(marker.run, message.id));
    }
    if (message.kind !== "subagents") continue;
    for (const subagent of message.subagents ?? []) {
      if (subagent.status !== "running" || seen.has(subagent.id)) continue;
      seen.add(subagent.id);
      sources.push(subagentWorker(subagent, message.id));
    }
  }
  return sources.reverse();
}
