import {
  isTaskTeachTarget,
  TASK_TEACH_COORDINATE_LIMIT,
  TASK_TEACH_IDLE_STATE,
  TASK_TEACH_MAX_DURATION_MS,
  TASK_TEACH_MAX_PARAMETERS,
  TASK_TEACH_MAX_STEPS,
  TASK_TEACH_MAX_TABS,
  type TaskTeachDraft,
  type TaskTeachGap,
  type TaskTeachLimit,
  type TaskTeachParameter,
  type TaskTeachState,
  type TaskTeachStep,
  type TaskTeachSurface,
  type TaskTeachTabAction,
  type TaskTeachTarget,
} from "@marion/contracts/ipc";
import { scrubTeachTarget, scrubTeachText, type TaskTeachFieldInfo, teachParameter, teachUrl } from "./teach-fields";
import { teachKeyAction } from "./teach-keys";
import { teachClickApproval, teachKeyApproval } from "./teach-safety";

export type TaskTeachObserved =
  | { kind: "open"; surface: TaskTeachSurface; tab?: number; url: string; title?: string | undefined }
  | { kind: "tab"; surface: TaskTeachSurface; tab: number; action: TaskTeachTabAction }
  | {
      kind: "click";
      surface: TaskTeachSurface;
      tab?: number;
      target: TaskTeachTarget;
      submitControl?: boolean;
      field?: boolean;
    }
  | {
      kind: "scroll";
      surface: TaskTeachSurface;
      tab?: number;
      deltaX: number;
      deltaY: number;
      target?: TaskTeachTarget;
    }
  | { kind: "select"; surface: TaskTeachSurface; tab?: number; target: TaskTeachTarget; option: string }
  | { kind: "check"; surface: TaskTeachSurface; tab?: number; target: TaskTeachTarget; checked: boolean }
  | {
      kind: "key";
      surface: TaskTeachSurface;
      tab?: number;
      key: string;
      inField?: boolean;
      submits?: boolean | null;
    }
  | { kind: "type"; surface: TaskTeachSurface; tab?: number; target: TaskTeachTarget; field: TaskTeachFieldInfo }
  | { kind: "app"; surface: TaskTeachSurface; tab?: number; app: string; window?: string | undefined }
  | { kind: "gap"; surface: TaskTeachSurface; tab?: number; reason: TaskTeachGap };

function sameTarget(left: TaskTeachTarget, right: TaskTeachTarget): boolean {
  if (left.css && right.css) return left.css === right.css;
  if (left.id && right.id) return left.id === right.id;
  return left.role === right.role && left.name === right.name && left.x === right.x && left.y === right.y;
}

function sameTab(
  left: { surface: TaskTeachSurface; tab?: number },
  right: { surface: TaskTeachSurface; tab?: number },
) {
  return left.surface === right.surface && left.tab === right.tab;
}

function clampScroll(delta: number): number {
  return Math.max(-TASK_TEACH_COORDINATE_LIMIT, Math.min(TASK_TEACH_COORDINATE_LIMIT, delta));
}

interface ActiveRecording {
  agentId: string;
  surface: TaskTeachSurface;
  startedAt: number;
  pausedAt: number | null;
  pausedMs: number;
  steps: TaskTeachStep[];
  parameters: TaskTeachParameter[];
  limit: TaskTeachLimit | null;
  nextId: number;
}

export interface TaskTeachRecorderOptions {
  now?: () => number;
  maxSteps?: number;
  maxDurationMs?: number;
}

export class TaskTeachRecorder {
  readonly #now: () => number;
  readonly #maxSteps: number;
  readonly #maxDurationMs: number;
  readonly #listeners = new Set<(state: TaskTeachState) => void>();
  #active: ActiveRecording | null = null;

  constructor(options: TaskTeachRecorderOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#maxSteps = options.maxSteps ?? TASK_TEACH_MAX_STEPS;
    this.#maxDurationMs = options.maxDurationMs ?? TASK_TEACH_MAX_DURATION_MS;
  }

  get maxDurationMs(): number {
    return this.#maxDurationMs;
  }

  onChange(listener: (state: TaskTeachState) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  state(): TaskTeachState {
    const active = this.#active;
    if (!active) return TASK_TEACH_IDLE_STATE;
    return {
      phase: active.pausedAt === null ? "recording" : "paused",
      agentId: active.agentId,
      surface: active.surface,
      startedAt: active.startedAt,
      pausedMs: active.pausedMs,
      steps: [...active.steps],
      parameters: [...active.parameters],
      limit: active.limit,
    };
  }

  isRecording(): boolean {
    return this.#active !== null;
  }

  recordsFor(agentId: string): boolean {
    return this.#active?.agentId === agentId;
  }

  start(surface: TaskTeachSurface, agentId: string): boolean {
    if (this.#active) return false;
    this.#active = {
      agentId,
      surface,
      startedAt: this.#now(),
      pausedAt: null,
      pausedMs: 0,
      steps: [],
      parameters: [],
      limit: null,
      nextId: 1,
    };
    this.#emit();
    return true;
  }

  pause(): TaskTeachState {
    const active = this.#active;
    if (active && active.pausedAt === null) {
      active.pausedAt = this.#now();
      this.#emit();
    }
    return this.state();
  }

  resume(): TaskTeachState {
    const active = this.#active;
    if (active && active.pausedAt !== null) {
      active.pausedMs += this.#now() - active.pausedAt;
      active.pausedAt = null;
      this.#checkTime(active);
      this.#emit();
    }
    return this.state();
  }

  undo(): TaskTeachState {
    const active = this.#active;
    const removed = active?.steps.pop();
    if (active && removed) {
      if (
        removed.kind === "type" &&
        !active.steps.some((step) => step.kind === "type" && step.parameter === removed.parameter)
      )
        active.parameters = active.parameters.filter((parameter) => parameter.name !== removed.parameter);
      if (active.limit === "steps") active.limit = null;
      this.#emit();
    }
    return this.state();
  }

  checkTime(): TaskTeachState {
    const active = this.#active;
    if (active && this.#checkTime(active)) this.#emit();
    return this.state();
  }

  stop(save: boolean): TaskTeachDraft | null {
    const active = this.#active;
    this.#active = null;
    if (active) this.#emit();
    if (!active || !save) return null;
    const surfaces = [...new Set(active.steps.map((step) => step.surface))];
    return {
      surfaces: surfaces.length > 0 ? surfaces : [active.surface],
      agentId: active.agentId,
      steps: active.steps,
      parameters: active.parameters,
    };
  }

  record(observed: TaskTeachObserved): boolean {
    const active = this.#active;
    if (!active) return false;
    if (active.pausedAt !== null || active.limit !== null) return true;
    if (this.#checkTime(active)) {
      this.#emit();
      return true;
    }
    if (this.#add(active, observed)) {
      if (active.steps.length >= this.#maxSteps) active.limit = "steps";
      this.#emit();
    }
    return true;
  }

  #checkTime(active: ActiveRecording): boolean {
    if (active.limit !== null || active.pausedAt !== null) return false;
    if (this.#now() - active.startedAt - active.pausedMs < this.#maxDurationMs) return false;
    active.limit = "time";
    return true;
  }

  #id(active: ActiveRecording): string {
    const id = `s${active.nextId}`;
    active.nextId += 1;
    return id;
  }

  #add(active: ActiveRecording, observed: TaskTeachObserved): boolean {
    const steps = active.steps;
    const last = steps.at(-1);
    if (observed.tab !== undefined && observed.tab >= TASK_TEACH_MAX_TABS)
      return this.#gap(active, { surface: observed.surface }, "hidden");
    const place = { surface: observed.surface, ...(observed.tab === undefined ? {} : { tab: observed.tab }) };
    switch (observed.kind) {
      case "open": {
        const url = teachUrl(observed.url);
        if (!url) return false;
        const title = observed.title ? scrubTeachText(observed.title) : "";
        const step: TaskTeachStep = { id: "", kind: "open", ...place, url: url.url, ...(title ? { title } : {}) };
        const latest = steps.findLastIndex((entry) => entry.kind !== "tab" && sameTab(entry, step));
        const previous = steps[latest];
        if (previous?.kind === "open" && previous.url === step.url) {
          if (!title || previous.title === title) return false;
          steps[latest] = { ...step, id: previous.id };
          return true;
        }
        if (last?.kind === "click" && sameTab(last, step))
          steps[steps.length - 1] = { ...last, expect: { path: url.path } };
        steps.push({ ...step, id: this.#id(active) });
        return true;
      }
      case "tab":
        if (last?.kind === "tab" && last.tab === observed.tab && observed.action === "switch") return false;
        steps.push({
          id: this.#id(active),
          kind: "tab",
          surface: observed.surface,
          tab: observed.tab,
          action: observed.action,
        });
        return true;
      case "click": {
        const target = scrubTeachTarget(observed.target);
        if (Object.keys(target).length === 0) return false;
        if (!isTaskTeachTarget(target)) return this.#gap(active, place, "hidden");
        if (
          (last?.kind === "type" || last?.kind === "select" || (last?.kind === "click" && target.role === "textbox")) &&
          sameTab(last, place) &&
          sameTarget(last.target, target)
        )
          return false;
        const approval = teachClickApproval(target, observed.submitControl === true, observed.field === true);
        const step: TaskTeachStep = {
          id: this.#id(active),
          kind: "click",
          ...place,
          target,
          ...(approval ? { approval } : {}),
        };
        const opened = steps.findLastIndex((entry) => entry.kind === "tab" && entry.action === "popup");
        if (opened >= 0 && opened >= steps.length - 2 && steps[opened]?.tab !== observed.tab)
          steps.splice(opened, 0, step);
        else steps.push(step);
        return true;
      }
      case "scroll": {
        if (observed.deltaX === 0 && observed.deltaY === 0) return false;
        const merged = last?.kind === "scroll" && sameTab(last, place) ? last : null;
        const scrubbed = merged || !observed.target ? merged?.target : scrubTeachTarget(observed.target);
        const target = isTaskTeachTarget(scrubbed) ? scrubbed : undefined;
        let id = merged?.id;
        let leftX = (merged?.deltaX ?? 0) + observed.deltaX;
        let leftY = (merged?.deltaY ?? 0) + observed.deltaY;
        if (merged) steps.pop();
        do {
          const deltaX = clampScroll(leftX);
          const deltaY = clampScroll(leftY);
          steps.push({
            id: id ?? this.#id(active),
            kind: "scroll",
            ...place,
            deltaX,
            deltaY,
            ...(target ? { target } : {}),
          });
          id = undefined;
          leftX -= deltaX;
          leftY -= deltaY;
        } while ((leftX !== 0 || leftY !== 0) && steps.length < this.#maxSteps);
        return true;
      }
      case "select": {
        const target = scrubTeachTarget(observed.target);
        const option = scrubTeachText(observed.option);
        if (!option) return false;
        if (!isTaskTeachTarget(target)) return this.#gap(active, place, "hidden");
        const id = this.#replaceable(active, target, place);
        const step: TaskTeachStep = { id, kind: "select", ...place, target, option };
        if (id === last?.id) steps[steps.length - 1] = step;
        else steps.push(step);
        return true;
      }
      case "check": {
        const target = scrubTeachTarget(observed.target);
        if (!isTaskTeachTarget(target)) return this.#gap(active, place, "hidden");
        const id = this.#replaceable(active, target, place);
        const step: TaskTeachStep = { id, kind: "check", ...place, target, checked: observed.checked };
        if (id === last?.id) steps[steps.length - 1] = step;
        else steps.push(step);
        return true;
      }
      case "key": {
        const key = observed.key.replace(/(^|\+)Return$/u, "$1Enter");
        const action = teachKeyAction(key, observed.inField === true);
        if (action === "ignore" || action === "typing") return false;
        if (action === "gap-key" || action === "gap-typing")
          return this.#gap(active, place, action === "gap-key" ? "key" : "typing");
        const approval = teachKeyApproval(key, observed.submits ?? null);
        steps.push({ id: this.#id(active), kind: "key", ...place, key, ...(approval ? { approval } : {}) });
        return true;
      }
      case "app": {
        const app = scrubTeachText(observed.app);
        const window = observed.window ? scrubTeachText(observed.window) : "";
        if (!app) return false;
        if (last?.kind === "app" && last.app === app && (last.window ?? "") === window) return false;
        steps.push({
          id: this.#id(active),
          kind: "app",
          surface: observed.surface,
          app,
          ...(window ? { window } : {}),
        });
        return true;
      }
      case "gap":
        return this.#gap(active, place, observed.reason);
      case "type": {
        const target = scrubTeachTarget(observed.target);
        if (!isTaskTeachTarget(target)) return this.#gap(active, place, "typing");
        if (last?.kind === "type" && sameTab(last, place) && sameTarget(last.target, target)) return false;
        const known = steps.find(
          (step): step is Extract<TaskTeachStep, { kind: "type" }> =>
            step.kind === "type" && sameTab(step, place) && sameTarget(step.target, target),
        );
        let name = known?.parameter;
        if (!name) {
          if (active.parameters.length >= TASK_TEACH_MAX_PARAMETERS) return this.#gap(active, place, "typing");
          const parameter = teachParameter(
            observed.field,
            new Set(active.parameters.map((entry) => entry.name)),
            `Text ${active.parameters.length + 1}`,
          );
          active.parameters.push(parameter);
          name = parameter.name;
        }
        const focus = last?.kind === "click" && sameTab(last, place) && sameTarget(last.target, target) ? last : null;
        if (focus) steps.pop();
        steps.push({ id: focus?.id ?? this.#id(active), kind: "type", ...place, target, parameter: name });
        return true;
      }
    }
  }

  #gap(active: ActiveRecording, place: { surface: TaskTeachSurface; tab?: number }, reason: TaskTeachGap): boolean {
    const last = active.steps.at(-1);
    if (last?.kind === "gap" && last.reason === reason && sameTab(last, place)) return false;
    active.steps.push({ id: this.#id(active), kind: "gap", ...place, reason });
    return true;
  }

  #replaceable(active: ActiveRecording, target: TaskTeachTarget, place: { surface: TaskTeachSurface; tab?: number }) {
    const last = active.steps.at(-1);
    if (last && (last.kind === "click" || last.kind === "select" || last.kind === "check") && sameTab(last, place))
      if (sameTarget(last.target, target)) return last.id;
    return this.#id(active);
  }

  #emit(): void {
    const state = this.state();
    for (const listener of this.#listeners) {
      try {
        listener(state);
      } catch {}
    }
  }
}
