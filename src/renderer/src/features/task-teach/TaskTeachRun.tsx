import type {
  TaskTeachDraft,
  TaskTeachParameter,
  TaskTeachRunProgress,
  TaskTeachRunReport,
  TaskTeachSaved,
  TaskTeachStep,
} from "@marion/contracts/ipc";
import { toast } from "@marion/ui";
import {
  type TaskTeachRunState,
  TaskTeachSheet,
  type TaskTeachSheetAgent,
} from "@marion/ui/features/task-teach/TaskTeachSheet";
import { useText } from "@marion/ui/text";
import { createSignal, onCleanup } from "solid-js";
import { taskTeachPort } from "./task-teach-port";

export function mergeTaskTeachReports(before: TaskTeachRunReport, next: TaskTeachRunReport): TaskTeachRunReport {
  const steps = new Map(before.steps.map((step) => [step.id, step]));
  for (const step of next.steps) steps.set(step.id, step);
  const repairs = new Map(before.repairs.map((repair) => [repair.id, repair]));
  for (const repair of next.repairs) repairs.set(repair.id, repair);
  return { steps: [...steps.values()], repairs: [...repairs.values()] };
}

export function taskTeachRunState(draft: TaskTeachDraft, progress: TaskTeachRunProgress): TaskTeachRunState {
  const { report, current } = progress;
  const failed = report.steps.find((step) => step.status === "failed");
  if (failed) {
    const index = draft.steps.findIndex((step) => step.id === failed.id);
    return { phase: "failed", report, step: index < 0 ? null : index + 1 };
  }
  if (current !== null) return { phase: "running", report, current };
  const reported = new Set(report.steps.map((step) => step.id));
  return draft.steps.every((step) => reported.has(step.id)) ? { phase: "done", report } : { phase: "waiting", report };
}

export function TaskTeachRun(props: {
  draft: TaskTeachDraft;
  agents: readonly TaskTeachSheetAgent[];
  onSendToChat?: ((steps: readonly TaskTeachStep[], parameters: readonly TaskTeachParameter[]) => void) | undefined;
  onClose: () => void;
}) {
  const { t, errorMessage } = useText();
  const taskTeach = taskTeachPort();
  const [saved, setSaved] = createSignal<(TaskTeachSaved & { agentName: string }) | null>(null);
  const [draft, setDraft] = createSignal(props.draft);
  const [runId, setRunId] = createSignal<string | null>(null);
  const [run, setRun] = createSignal<TaskTeachRunState>({ phase: "idle" });
  const [repaired, setRepaired] = createSignal(false);
  onCleanup(
    taskTeach.onProgress((progress) => {
      if (progress.runId !== runId()) return;
      const before = run();
      const merged = before.phase === "idle" ? progress.report : mergeTaskTeachReports(before.report, progress.report);
      setRun(taskTeachRunState(draft(), { ...progress, report: merged }));
    }),
  );
  const agents = () => props.agents;

  return (
    <TaskTeachSheet
      draft={props.draft}
      agents={agents()}
      saved={saved()}
      run={run()}
      repaired={repaired()}
      onSave={async (input) => {
        try {
          const result = await taskTeach.save(input);
          const agentName = agents().find((agent) => agent.id === input.agentId)?.name ?? "";
          setDraft({ ...props.draft, agentId: input.agentId, steps: input.steps, parameters: input.parameters });
          setSaved({ ...result, agentName });
          return true;
        } catch (error) {
          toast(errorMessage(error, t("browser.error.teachSave")));
          return false;
        }
      }}
      onRun={async (values) => {
        const current = saved();
        if (!current) return;
        setRepaired(false);
        try {
          const started = await taskTeach.run({
            workflowId: current.workflowId,
            requestId: crypto.randomUUID(),
            values,
          });
          setRunId(started.run.id);
          setRun({ phase: "running", report: { steps: [], repairs: [] }, current: null });
        } catch (error) {
          toast(errorMessage(error, t("browser.teach.run.error")));
        }
      }}
      onRepair={async () => {
        const current = saved();
        const id = runId();
        if (!current || !id) return;
        try {
          await taskTeach.repair({ workflowId: current.workflowId, runId: id });
          setRepaired(true);
        } catch (error) {
          toast(errorMessage(error, t("browser.error.teachSave")));
        }
      }}
      onSendToChat={props.onSendToChat}
      onClose={props.onClose}
    />
  );
}
