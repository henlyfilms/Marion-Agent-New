import type { TaskTeachParameter, TaskTeachStep, TaskTeachTarget } from "@marion/contracts/ipc";
import type { AppTranslate } from "@marion/i18n";

function placeOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `\`${parsed.host}${parsed.pathname}\``;
  } catch {
    return `\`${url}\``;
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
      return name
        ? t("browser.teach.step.click", { number, name })
        : t("browser.teach.step.clickUnnamed", { number, role: step.target.role ?? "" });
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
  }
}

export function taskTeachStepAsks(step: TaskTeachStep, parameters: readonly TaskTeachParameter[]): boolean {
  if ((step.kind === "click" || step.kind === "key") && step.approval) return true;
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
