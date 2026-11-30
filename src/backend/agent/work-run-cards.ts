import {
  type AgentReasoningEffort,
  type ConversationWorkRun,
  type ConversationWorkRunContext,
  type ConversationWorkRunKind,
  type ConversationWorkRunProvider,
  type ConversationWorkRunStatus,
  type ConversationWorkRunStepKind,
  type ConversationWorkRunUsage,
  WORK_RUN_DETAIL_LIMIT,
  WORK_RUN_STEP_LIMIT,
  WORK_RUN_TITLE_LIMIT,
  workRunText,
} from "@marion/contracts/ipc";

export interface WorkRunStart {
  id: string;
  kind: ConversationWorkRunKind;
  provider: ConversationWorkRunProvider;
  model: string | null;
  effort: AgentReasoningEffort | null;
  title: string;
  folder: string | null;
  step: { kind: ConversationWorkRunStepKind; detail: string };
}

export function startWorkRun(start: WorkRunStart, now = new Date()): ConversationWorkRun {
  return withStep(
    {
      id: start.id,
      kind: start.kind,
      provider: start.provider,
      model: start.model,
      effort: start.effort,
      title: workRunText(start.title, WORK_RUN_TITLE_LIMIT),
      folder: start.folder,
      url: null,
      status: "running",
      startedAt: now.toISOString(),
      endedAt: null,
      steps: [],
      error: null,
    },
    start.step.kind,
    start.step.detail,
  );
}

export function withStep(
  run: ConversationWorkRun,
  kind: ConversationWorkRunStepKind,
  detail: string,
): ConversationWorkRun {
  const step = { id: `${run.id}:${run.steps.length}`, kind, detail: workRunText(detail, WORK_RUN_DETAIL_LIMIT) };
  return { ...run, steps: [...run.steps, step].slice(-WORK_RUN_STEP_LIMIT) };
}

export interface WorkRunEnd {
  status: Exclude<ConversationWorkRunStatus, "running">;
  error: string | null;
  url?: string | null;
  model?: string | null;
  context?: ConversationWorkRunContext | null;
  usage?: ConversationWorkRunUsage | null;
}

export function endWorkRun(run: ConversationWorkRun, end: WorkRunEnd, now = new Date()): ConversationWorkRun {
  const error = end.error === null ? null : workRunText(end.error, WORK_RUN_DETAIL_LIMIT) || null;
  const ended: ConversationWorkRun = {
    ...run,
    status: end.status,
    endedAt: now.toISOString(),
    error,
    url: end.url ?? run.url,
    model: end.model ?? run.model,
    ...(end.context ? { context: end.context } : {}),
    ...(end.usage ? { usage: end.usage } : {}),
  };
  if (error !== null) return withStep(ended, "error", error);
  if (end.status === "stopped") return withStep(ended, "stop", "");
  if (end.url) return withStep(ended, "link", end.url);
  return withStep(ended, "finish", "");
}

export function stopRunningWorkRun(run: ConversationWorkRun | undefined, now = new Date()): ConversationWorkRun | null {
  if (run?.status !== "running") return null;
  return endWorkRun(run, { status: "stopped", error: null }, now);
}

export function workRunMessageId(runId: string): string {
  return `work-run:${runId}`;
}
