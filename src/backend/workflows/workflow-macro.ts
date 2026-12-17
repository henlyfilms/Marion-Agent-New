import {
  readTaskTeachMacro,
  TASK_TEACH_MACRO_FIELD,
  type TaskTeachApproval,
  type TaskTeachMacro,
  type TaskTeachRunReport,
  taskTeachStepOutput,
  taskTeachValuesFrom,
  type WorkflowNode,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { Duration, Effect, Exit } from "effect";
import { TASK_TEACH_FROM_FIELD, TASK_TEACH_TO_FIELD, teachStepWords } from "../task-teach/teach-compile";
import type { TaskTeachAsk } from "../task-teach/teach-replay";
import { teachRecordedApprovals } from "../task-teach/teach-safety";
import type { StoredWorkflowStep, WorkflowStepEnd } from "./workflow-run-store";

const AGENT_POLL = Duration.millis(500);
const ENDED = new Set(["completed", "failed", "cancelled", "interrupted"]);
const FAILED_ANSWER = /\bFAILED\b/u;

interface WorkflowMacroRequest {
  workflowId: string;
  runId: string;
  stepId: string;
  agentId: string;
  macro: TaskTeachMacro;
  from: number;
  to: number;
  values: Readonly<Record<string, string>>;
  approved: ReadonlyMap<string, ReadonlySet<TaskTeachApproval>>;
  askAgent: (text: string, stepKey: string) => Effect.Effect<boolean>;
}

interface WorkflowMacroOutcome {
  ok: boolean;
  failedStep: string | null;
  report: TaskTeachRunReport;
  ask: TaskTeachAsk | null;
  error?: string;
}

export interface WorkflowMacroResume {
  from: number;
  approved: ReadonlyMap<string, ReadonlySet<TaskTeachApproval>>;
  report: TaskTeachRunReport;
}

export type WorkflowMacroRunner = (request: WorkflowMacroRequest) => Effect.Effect<WorkflowMacroOutcome>;

export interface WorkflowMacroNode {
  macro: TaskTeachMacro;
  from: number;
  to: number;
}

export function workflowMacroNode(node: WorkflowNode | undefined): WorkflowMacroNode | null | "invalid" {
  if (node?.kind !== "agent" || node.fields[TASK_TEACH_MACRO_FIELD] === undefined) return null;
  const macro = readTaskTeachMacro(node.fields[TASK_TEACH_MACRO_FIELD]);
  const from = node.fields[TASK_TEACH_FROM_FIELD];
  const to = node.fields[TASK_TEACH_TO_FIELD];
  if (!macro || typeof from !== "number" || typeof to !== "number") return "invalid";
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > macro.steps.length || from >= to)
    return "invalid";
  return { macro, from, to };
}

export interface WorkflowMacroContext {
  runner: WorkflowMacroRunner | undefined;
  title: string;
  gateApproved: boolean;
  resume: WorkflowMacroResume | null;
  awaitApproval(step: StoredWorkflowStep, question: string, resume: WorkflowMacroResume): void;
  settle(step: StoredWorkflowStep, end: WorkflowStepEnd): void;
  sendHandoff(step: StoredWorkflowStep, agentId: string, text: string, key: string): Effect.Effect<string | null>;
  delivery(deliveryId: string): { status: string; turnId: string | null; error: string | null } | null;
  turnAnswer(agentId: string, turnId: string): string | null;
  stopDelivery(agentId: string, deliveryId: string): Effect.Effect<void>;
}

export const runWorkflowMacro = Effect.fn("Workflows.runMacro")(function* (
  context: WorkflowMacroContext,
  step: StoredWorkflowStep,
  found: WorkflowMacroNode | "invalid",
) {
  if (found === "invalid") {
    context.settle(step, { status: "failed", error: sourceText("error.workflow.taskMacroInvalid") });
    return;
  }
  if (!context.runner || !step.agentId) {
    context.settle(step, { status: "failed", error: sourceText("error.workflow.taskMacroUnavailable") });
    return;
  }
  const agentId = step.agentId;
  const given = taskTeachValuesFrom(step.input, found.macro.parameters);
  const values: Record<string, string> = { ...given };
  const missing: string[] = [];
  for (const parameter of found.macro.parameters) {
    if (parameter.type === "secret" || values[parameter.name]) continue;
    const used = found.macro.steps
      .slice(found.from, found.to)
      .some((entry) => entry.kind === "type" && entry.parameter === parameter.name);
    if (parameter.example) values[parameter.name] = parameter.example;
    else if (used) missing.push(parameter.name);
  }
  if (missing.length > 0) {
    context.settle(step, {
      status: "failed",
      error: sourceText("error.workflow.taskMacroValues", { fields: missing.join(", ") }),
    });
    return;
  }
  const askAgent = Effect.fn("Workflows.macroAskAgent")(function* (text: string, stepKey: string) {
    const deliveryId = yield* context.sendHandoff(step, agentId, text, `workflow-step:${step.id}:teach:${stepKey}`);
    if (deliveryId === null) return false;
    const waited = Effect.gen(function* () {
      for (;;) {
        const delivery = context.delivery(deliveryId);
        if (!delivery) return false;
        if (ENDED.has(delivery.status)) {
          if (delivery.status !== "completed" || delivery.error) return false;
          const answer = delivery.turnId ? context.turnAnswer(agentId, delivery.turnId) : null;
          return answer !== null && !FAILED_ANSWER.test(answer);
        }
        yield* Effect.sleep(AGENT_POLL);
      }
    });
    return yield* waited.pipe(Effect.onInterrupt(() => context.stopDelivery(agentId, deliveryId)));
  });
  const approved = new Map<string, ReadonlySet<TaskTeachApproval>>(context.resume?.approved ?? []);
  const gate = found.macro.steps[found.from];
  if (context.gateApproved && gate && !context.resume) {
    const recorded = teachRecordedApprovals(gate);
    if (recorded.length > 0) approved.set(gate.id, new Set(recorded));
  }
  const from = context.resume?.from ?? found.from;
  const outcome = yield* context
    .runner({
      workflowId: step.workflowId,
      runId: step.runId ?? step.id,
      stepId: step.id,
      agentId,
      macro: found.macro,
      from,
      to: found.to,
      values,
      approved,
      askAgent,
    })
    .pipe(Effect.exit);
  if (Exit.isFailure(outcome)) {
    context.settle(step, { status: "failed", error: sourceText("error.workflow.taskMacroUnavailable") });
    return;
  }
  const before = context.resume?.report ?? { steps: [], repairs: [] };
  const report: TaskTeachRunReport = {
    steps: [...before.steps, ...outcome.value.report.steps],
    repairs: [...before.repairs, ...outcome.value.report.repairs],
  };
  const ask = outcome.value.ask;
  const asked = ask ? found.macro.steps[ask.index] : undefined;
  if (ask && asked) {
    const given = new Map(approved);
    given.set(ask.stepId, new Set([...(approved.get(ask.stepId) ?? []), ...ask.approvals]));
    context.awaitApproval(
      step,
      sourceText("error.workflow.taskTeachApprove", {
        task: context.title,
        step: teachStepWords(asked, found.macro.parameters),
      }),
      { from: ask.index, approved: given, report },
    );
    return;
  }
  const output = taskTeachStepOutput(values, report);
  if (outcome.value.ok) {
    context.settle(step, { status: "done", output });
    return;
  }
  const failedIndex = found.macro.steps.findIndex((entry) => entry.id === outcome.value.failedStep);
  context.settle(step, {
    status: "failed",
    output,
    error: outcome.value.error ?? sourceText("error.workflow.taskMacroFailed", { step: failedIndex + 1 }),
  });
});
