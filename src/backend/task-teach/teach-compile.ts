import {
  encodeTaskTeachMacro,
  TASK_TEACH_MACRO_FIELD,
  type TaskTeachMacro,
  type TaskTeachParameter,
  type TaskTeachStep,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { secretParameters } from "./teach-replay";

export const TASK_TEACH_FROM_FIELD = "macroFrom";
export const TASK_TEACH_TO_FIELD = "macroTo";
const NODE_GAP = 420;

function quoted(text: string | undefined): string {
  return text ? `“${text}”` : "";
}

export function teachStepWords(step: TaskTeachStep, parameters: readonly TaskTeachParameter[]): string {
  const label = (name: string) => parameters.find((parameter) => parameter.name === name)?.label ?? name;
  const control = (target: { role?: string; name?: string; text?: string }) =>
    quoted(target.name ?? target.text) || target.role || sourceText("error.workflow.taskStepControl");
  switch (step.kind) {
    case "open":
      return sourceText("error.workflow.taskStepOpen", { url: step.url });
    case "tab":
      return sourceText("error.workflow.taskStepTab", { number: (step.tab ?? 0) + 1 });
    case "click":
      return sourceText("error.workflow.taskStepClick", { control: control(step.target) });
    case "scroll":
      return sourceText(step.deltaY >= 0 ? "error.workflow.taskStepScrollDown" : "error.workflow.taskStepScrollUp");
    case "select":
      return sourceText("error.workflow.taskStepSelect", { option: step.option, control: control(step.target) });
    case "check":
      return sourceText(step.checked ? "error.workflow.taskStepCheck" : "error.workflow.taskStepUncheck", {
        control: control(step.target),
      });
    case "key":
      return sourceText("error.workflow.taskStepKey", { key: step.key });
    case "type":
      return sourceText("error.workflow.taskStepType", {
        field: label(step.parameter),
        name: `{{${step.parameter}}}`,
      });
  }
}

interface MacroPart {
  from: number;
  to: number;
  gate: { kind: "approval" | "secret"; step: TaskTeachStep } | null;
}

export function teachMacroParts(
  steps: readonly TaskTeachStep[],
  parameters: readonly TaskTeachParameter[],
): MacroPart[] {
  const secrets = secretParameters(parameters);
  const parts: MacroPart[] = [];
  let current: MacroPart = { from: 0, to: 0, gate: null };
  steps.forEach((step, index) => {
    const secret = step.kind === "type" && secrets.has(step.parameter);
    const approval = (step.kind === "click" || step.kind === "key") && step.approval !== undefined;
    if ((secret || approval) && index > 0) {
      current.to = index;
      parts.push(current);
      current = { from: index, to: index, gate: null };
    }
    if (secret || approval) current.gate = { kind: secret ? "secret" : "approval", step };
  });
  current.to = steps.length;
  parts.push(current);
  return parts.filter((part) => part.to > part.from);
}

export function compileTaskTeachGraph(input: {
  title: string;
  agentId: string;
  agentName: string;
  macro: TaskTeachMacro;
}): WorkflowGraph {
  const { macro } = input;
  const encoded = encodeTaskTeachMacro(macro);
  const nodes: WorkflowNode[] = [{ id: "trigger", kind: "trigger", at: { x: 0, y: 0 }, fields: { trigger: "manual" } }];
  const edges: WorkflowEdge[] = [];
  const link = (from: string, to: string) => edges.push({ id: `${from}-${to}`, from, to, type: "text" });
  let previous = "trigger";
  for (const [index, part] of teachMacroParts(macro.steps, macro.parameters).entries()) {
    if (part.gate) {
      const id = `approval-${index + 1}`;
      const question =
        part.gate.kind === "secret" && part.gate.step.kind === "type"
          ? sourceText("error.workflow.taskTeachSecret", {
              task: input.title,
              field: teachStepWords(part.gate.step, macro.parameters),
              agent: input.agentName,
            })
          : sourceText("error.workflow.taskTeachApprove", {
              task: input.title,
              step: teachStepWords(part.gate.step, macro.parameters),
            });
      nodes.push({ id, kind: "approval", at: { x: nodes.length * NODE_GAP, y: 0 }, fields: { question } });
      link(previous, id);
      previous = id;
    }
    const id = `macro-${index + 1}`;
    const task = macro.steps
      .slice(part.from, part.to)
      .map((step) => teachStepWords(step, macro.parameters))
      .join("\n");
    nodes.push({
      id,
      kind: "agent",
      at: { x: nodes.length * NODE_GAP, y: 0 },
      fields: {
        agentId: input.agentId,
        task,
        [TASK_TEACH_MACRO_FIELD]: encoded,
        [TASK_TEACH_FROM_FIELD]: part.from,
        [TASK_TEACH_TO_FIELD]: part.to,
      },
    });
    link(previous, id);
    previous = id;
  }
  return { nodes, edges, strokes: [] };
}

export function teachRunInputExample(parameters: readonly TaskTeachParameter[]): string {
  const example = Object.fromEntries(
    parameters
      .filter((parameter) => parameter.type !== "secret")
      .map((parameter) => [parameter.name, parameter.example ?? `<${parameter.label}>`]),
  );
  return JSON.stringify(example);
}

export function compileTaskTeachSkill(input: { title: string; workflowId: string; macro: TaskTeachMacro }): {
  description: string;
  instructions: string;
} {
  const { macro } = input;
  const inputs = macro.parameters.map((parameter) =>
    parameter.type === "secret"
      ? `- \`{{${parameter.name}}}\`: ${parameter.label} (secret). Never ask for it in chat and never type it. The owner types it in the tab when the macro asks.`
      : `- \`{{${parameter.name}}}\`: ${parameter.label} (${parameter.type})${parameter.example ? `, for example ${parameter.example}` : ""}.`,
  );
  const steps = macro.steps.map((step, index) => {
    const words = teachStepWords(step, macro.parameters);
    const asks =
      (step.kind === "click" || step.kind === "key") && step.approval ? " The owner approves this step first." : "";
    return `${index + 1}. ${words}${asks}`;
  });
  const instructions = [
    `# ${input.title}`,
    "",
    "The owner showed this task with Teach a Task. A saved macro does the same steps again with no model call.",
    "",
    "## Inputs",
    ...(inputs.length > 0 ? inputs : ["- None."]),
    "",
    "## How to run the macro",
    `Call run_workflow with workflowId \`${input.workflowId}\` and input as one JSON object, for example \`${teachRunInputExample(macro.parameters)}\`.`,
    "The macro runs each step deterministically. When a step cannot find its target, you get a request to do only that one step with the browser or computer tools. Do only that step, then stop.",
    "Steps that send, pay, delete or submit wait for the owner's approval. Never try to go around an approval.",
    "If the macro is not available, do the steps below yourself and ask the owner for each input.",
    "",
    "## Steps",
    ...steps,
  ].join("\n");
  const description = `Do the task “${input.title}” that the owner showed. Use it when the owner asks for this task. Runs the saved macro ${input.workflowId}.`;
  return { description, instructions };
}

export function teachAgentStepText(
  step: TaskTeachStep,
  words: string,
  place: string | null,
  value: string | null,
): string {
  return [
    "A recorded task step did not find its target on the page. Do only this one step, then stop:",
    words,
    ...(place ? [`Use the browser tab ${place}. Do not open another tab.`] : []),
    ...(value !== null ? [`Type this text: ${value}`] : []),
    `Step id: ${step.id}. Do nothing more. Answer DONE when the step is done, or FAILED when you cannot do it.`,
  ].join("\n");
}
