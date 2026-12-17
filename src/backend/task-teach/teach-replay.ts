import type {
  TaskTeachApproval,
  TaskTeachParameter,
  TaskTeachRepair,
  TaskTeachRunReport,
  TaskTeachSelectorKind,
  TaskTeachStep,
  TaskTeachStepRun,
  TaskTeachSurface,
  TaskTeachTarget,
} from "@marion/contracts/ipc";
import { Effect } from "effect";
import {
  type TaskTeachActStep,
  type TaskTeachApprovals,
  type TaskTeachLive,
  teachIdentity,
  teachMissingApprovals,
  teachRecordedApprovals,
  teachRequiredApprovals,
} from "./teach-safety";

export type { TaskTeachActStep } from "./teach-safety";

export type TaskTeachSelector =
  | { kind: "testId" | "id" | "css"; css: string }
  | { kind: "role"; role: string; name?: string }
  | { kind: "text"; text: string }
  | { kind: "point"; x: number; y: number };

export interface TaskTeachDriver {
  readonly surface: TaskTeachSurface;
  open(step: Extract<TaskTeachStep, { kind: "open" }>): Effect.Effect<boolean>;
  tab(step: Extract<TaskTeachStep, { kind: "tab" }>): Effect.Effect<boolean>;
  find(step: TaskTeachActStep, selector: TaskTeachSelector): Effect.Effect<TaskTeachLive | null>;
  act(step: TaskTeachActStep, selector: TaskTeachSelector, value: string | null): Effect.Effect<boolean>;
  submits(step: Extract<TaskTeachStep, { kind: "key" }>): Effect.Effect<boolean | null>;
  key(step: Extract<TaskTeachStep, { kind: "key" }>): Effect.Effect<boolean>;
  app(step: Extract<TaskTeachStep, { kind: "app" }>): Effect.Effect<boolean>;
  scroll(step: Extract<TaskTeachStep, { kind: "scroll" }>): Effect.Effect<boolean>;
  locate?(step: Extract<TaskTeachStep, { kind: "key" | "scroll" }>): Effect.Effect<"ok" | "agent" | "stop">;
  reached(tab: number | undefined, path: string): Effect.Effect<boolean>;
  recapture(step: TaskTeachActStep, since: number): Effect.Effect<TaskTeachTarget | null>;
  place(tab: number | undefined): string | null;
}

export interface TaskTeachReplayHooks {
  driver(surface: TaskTeachSurface): TaskTeachDriver | null;
  askAgent(
    step: TaskTeachStep,
    place: string | null,
    value: string | null,
    approved: readonly TaskTeachApproval[],
  ): Effect.Effect<boolean>;
  progress(report: TaskTeachRunReport, current: string | null): void;
  approved?: TaskTeachApprovals;
}

export interface TaskTeachAsk {
  stepId: string;
  index: number;
  approvals: TaskTeachApproval[];
}

export interface TaskTeachReplayResult {
  ok: boolean;
  failedStep: string | null;
  report: TaskTeachRunReport;
  ask: TaskTeachAsk | null;
}

function cssString(value: string): string {
  return `"${value.replace(/["\\]/gu, "\\$&").replace(/\n/gu, "\\a ")}"`;
}

function teachSelectors(target: TaskTeachTarget): TaskTeachSelector[] {
  const selectors: TaskTeachSelector[] = [];
  if (target.testId) selectors.push({ kind: "testId", css: `[data-testid=${cssString(target.testId)}]` });
  if (target.id) selectors.push({ kind: "id", css: `[id=${cssString(target.id)}]` });
  if (target.role && target.name) selectors.push({ kind: "role", role: target.role, name: target.name });
  if (target.text) selectors.push({ kind: "text", text: target.text });
  if (target.css) selectors.push({ kind: "css", css: target.css });
  if (target.x !== undefined && target.y !== undefined) selectors.push({ kind: "point", x: target.x, y: target.y });
  return selectors;
}

function isActStep(step: TaskTeachStep): step is TaskTeachActStep {
  return step.kind === "click" || step.kind === "type" || step.kind === "select" || step.kind === "check";
}

function opensTab(steps: readonly TaskTeachStep[], index: number): boolean {
  const step = steps[index];
  if (step?.kind !== "open") return false;
  for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
    const before = steps[earlier];
    if (!before || before.surface !== step.surface) continue;
    if (before.kind === "tab" && before.tab === step.tab) return before.action === "new";
    if (before.tab === step.tab) return false;
  }
  return true;
}

export function secretParameters(parameters: readonly TaskTeachParameter[]): ReadonlySet<string> {
  return new Set(parameters.filter((parameter) => parameter.type === "secret").map((parameter) => parameter.name));
}

export const replayTaskTeach = Effect.fn("TaskTeach.replay")(function* (
  steps: readonly TaskTeachStep[],
  parameters: readonly TaskTeachParameter[],
  values: Readonly<Record<string, string>>,
  hooks: TaskTeachReplayHooks,
  range: { from: number; to: number } = { from: 0, to: steps.length },
) {
  const secrets = secretParameters(parameters);
  const approved: TaskTeachApprovals = hooks.approved ?? new Map();
  const runs: TaskTeachStepRun[] = [];
  const repairs: TaskTeachRepair[] = [];
  const report = (): TaskTeachRunReport => ({ steps: [...runs], repairs: [...repairs] });
  const finish = (ok: boolean, failedStep: string | null, ask: TaskTeachAsk | null = null): TaskTeachReplayResult => {
    hooks.progress(report(), null);
    return { ok, failedStep, report: report(), ask };
  };
  for (let index = range.from; index < Math.min(range.to, steps.length); index += 1) {
    const step = steps[index];
    if (!step) break;
    hooks.progress(report(), step.id);
    const driver = hooks.driver(step.surface);
    const value = step.kind === "type" ? (values[step.parameter] ?? "") : null;
    const missing = (needed: readonly TaskTeachApproval[]) => teachMissingApprovals(step, needed, approved);
    const ask = (approvals: TaskTeachApproval[]) => finish(false, null, { stepId: step.id, index, approvals });
    const fallback = Effect.fn("TaskTeach.fallback")(function* () {
      if (step.kind === "type" && secrets.has(step.parameter)) return false;
      const since = Date.now();
      const given = [...(approved.get(step.id) ?? [])];
      const done = yield* hooks.askAgent(step, driver?.place(step.tab) ?? null, value, given);
      if (!done) return false;
      runs.push({ id: step.id, status: "fallback" });
      if (driver && isActStep(step)) {
        const target = yield* driver.recapture(step, since);
        if (target) repairs.push({ id: step.id, target });
      }
      return true;
    });
    if (step.kind === "type" && secrets.has(step.parameter)) {
      runs.push({ id: step.id, status: "skipped" });
      continue;
    }
    if (step.kind === "gap") {
      runs.push({ id: step.id, status: "failed" });
      return finish(false, step.id);
    }
    const recorded = missing(teachRecordedApprovals(step));
    if (recorded.length > 0) return ask(recorded);
    if (!driver) {
      if (yield* fallback()) continue;
      runs.push({ id: step.id, status: "failed" });
      return finish(false, step.id);
    }
    switch (step.kind) {
      case "open": {
        const navigates = opensTab(steps, index);
        if (navigates && step.url.includes("/:id")) {
          if (yield* fallback()) continue;
          runs.push({ id: step.id, status: "failed" });
          return finish(false, step.id);
        }
        const done = navigates ? yield* driver.open(step) : yield* driver.reached(step.tab, new URL(step.url).pathname);
        if (!done) {
          runs.push({ id: step.id, status: "failed" });
          return finish(false, step.id);
        }
        runs.push({ id: step.id, status: "done" });
        continue;
      }
      case "tab": {
        if (!(yield* driver.tab(step))) {
          runs.push({ id: step.id, status: "failed" });
          return finish(false, step.id);
        }
        runs.push({ id: step.id, status: "done" });
        continue;
      }
      case "app": {
        if (!(yield* driver.app(step))) {
          if (yield* fallback()) continue;
          runs.push({ id: step.id, status: "failed" });
          return finish(false, step.id);
        }
        runs.push({ id: step.id, status: "done" });
        continue;
      }
      case "key":
      case "scroll": {
        if (step.kind === "key") {
          const live = missing(teachRequiredApprovals(step, { submits: yield* driver.submits(step) }));
          if (live.length > 0) return ask(live);
        }
        const where = driver.locate ? yield* driver.locate(step) : "ok";
        if (where === "agent" && (yield* fallback())) continue;
        if (where !== "ok") {
          runs.push({ id: step.id, status: "failed" });
          return finish(false, step.id);
        }
        const done = step.kind === "key" ? yield* driver.key(step) : yield* driver.scroll(step);
        if (!done) {
          runs.push({ id: step.id, status: "failed" });
          return finish(false, step.id);
        }
        runs.push({ id: step.id, status: "done" });
        continue;
      }
      default: {
        let via: TaskTeachSelectorKind | null = null;
        let failed = false;
        const secret = step.kind === "type" && secrets.has(step.parameter);
        for (const selector of teachSelectors(step.target)) {
          const live = yield* driver.find(step, selector);
          if (!live) continue;
          const identity = teachIdentity(step, live, secret);
          if (identity === "unsafe") {
            failed = true;
            break;
          }
          if (identity === "drift") continue;
          const needed = missing(teachRequiredApprovals(step, { target: live }));
          if (needed.length > 0) return ask(needed);
          if (yield* driver.act(step, selector, value)) via = selector.kind;
          else failed = true;
          break;
        }
        if (failed) {
          runs.push({ id: step.id, status: "failed" });
          return finish(false, step.id);
        }
        if (via === null) {
          if (yield* fallback()) continue;
          runs.push({ id: step.id, status: "failed" });
          return finish(false, step.id);
        }
        if (step.kind === "click" && step.expect?.path && !(yield* driver.reached(step.tab, step.expect.path))) {
          runs.push({ id: step.id, status: "failed", via });
          return finish(false, step.id);
        }
        runs.push({ id: step.id, status: "done", via });
      }
    }
  }
  return finish(true, null);
});
