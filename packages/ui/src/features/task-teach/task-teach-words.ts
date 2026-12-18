import {
  isTaskTeachWaivable,
  type TaskTeachApproval,
  type TaskTeachParameter,
  type TaskTeachStep,
  type TaskTeachTarget,
} from "@marion/contracts/ipc";
import type { AppTranslate } from "@marion/i18n";

function placeOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return url;
  }
}

function controlName(target: TaskTeachTarget): string | undefined {
  return target.name ?? target.text;
}

export function taskTeachStepText(
  t: AppTranslate,
  step: TaskTeachStep,
  number: number,
  parameters: readonly TaskTeachParameter[],
): string {
  switch (step.kind) {
    case "open":
      return t("browser.teach.step.open", { number, page: placeOf(step.url) });
    case "tab":
      return t("browser.teach.step.tab", { number, tab: (step.tab ?? 0) + 1 });
    case "click": {
      const name = controlName(step.target);
      if (name) return t("browser.teach.step.click", { number, name });
      if (!step.target.role && step.target.x !== undefined) return t("browser.teach.step.point", { number });
      return t("browser.teach.step.clickUnnamed", { number, role: step.target.role ?? "" });
    }
    case "scroll":
      return t(step.deltaY >= 0 ? "browser.teach.step.scrollDown" : "browser.teach.step.scrollUp", { number });
    case "select":
      return t("browser.teach.step.select", {
        number,
        option: step.option,
        name: controlName(step.target) ?? step.target.role ?? "",
      });
    case "check":
      return t(step.checked ? "browser.teach.step.check" : "browser.teach.step.uncheck", {
        number,
        name: controlName(step.target) ?? step.target.role ?? "",
      });
    case "key":
      return t("browser.teach.step.key", { number, key: step.key });
    case "type": {
      const field = parameters.find((parameter) => parameter.name === step.parameter)?.label ?? step.parameter;
      return t("browser.teach.step.type", { number, field, value: `{{${step.parameter}}}` });
    }
    case "app":
      return step.window
        ? t("browser.teach.step.appWindow", { number, app: step.app, window: step.window })
        : t("browser.teach.step.app", { number, app: step.app });
    case "gap":
      return t("browser.teach.step.gap", { number });
  }
}

type PressStep = Extract<TaskTeachStep, { kind: "click" | "key" }>;

export function isTaskTeachPress(step: TaskTeachStep): step is PressStep {
  return step.kind === "click" || step.kind === "key";
}

function stepAsks(step: PressStep): boolean {
  return step.approval !== undefined && !(isTaskTeachWaivable(step.approval) && step.waived?.includes(step.approval));
}

export function taskTeachAskLocked(step: TaskTeachStep): boolean {
  return (
    isTaskTeachPress(step) &&
    step.approval !== undefined &&
    step.approval !== "owner" &&
    !isTaskTeachWaivable(step.approval)
  );
}

export function taskTeachAskReason(step: TaskTeachStep): TaskTeachApproval | null {
  return isTaskTeachPress(step) ? (step.approval ?? null) : null;
}

export function taskTeachWithAsk(step: TaskTeachStep, asks: boolean): TaskTeachStep {
  if (!isTaskTeachPress(step) || taskTeachAskLocked(step)) return step;
  const approval = step.approval;
  if (approval && isTaskTeachWaivable(approval)) {
    const waived = (step.waived ?? []).filter((entry) => entry !== approval);
    const { waived: _waived, ...rest } = step;
    return asks ? { ...rest, ...(waived.length > 0 ? { waived } : {}) } : { ...rest, waived: [...waived, approval] };
  }
  if (asks) return { ...step, approval: "owner" };
  const { approval: _approval, ...rest } = step;
  return rest;
}

export function taskTeachStepAsks(step: TaskTeachStep, parameters: readonly TaskTeachParameter[]): boolean {
  if (isTaskTeachPress(step)) return stepAsks(step);
  return (
    step.kind === "type" &&
    parameters.some((parameter) => parameter.name === step.parameter && parameter.type === "secret")
  );
}

export function taskTeachStepsText(
  t: AppTranslate,
  steps: readonly TaskTeachStep[],
  parameters: readonly TaskTeachParameter[],
): string {
  const lines = steps.map((step, index) => taskTeachStepText(t, step, index + 1, parameters));
  return [t("browser.teach.steps"), ...lines].join("\n");
}
