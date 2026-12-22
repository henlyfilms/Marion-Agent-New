import {
  type CreateWorkflowInput,
  encodeTaskTeachMacro,
  type LinuxComputerControl,
  readTaskTeachMacro,
  type SaveWorkflowGraphInput,
  type StartWorkflowRunInput,
  TASK_TEACH_MACRO_FIELD,
  TASK_TEACH_NAME_CHARACTERS,
  type TaskTeachDraft,
  type TaskTeachRepair,
  type TaskTeachRepaired,
  type TaskTeachRepairInput,
  type TaskTeachRunInput,
  type TaskTeachSaved,
  type TaskTeachSaveInput,
  type TaskTeachStartInput,
  type TaskTeachState,
  type TaskTeachSurfaceInfo,
  taskTeachRunReportFrom,
  type WorkflowDetail,
  type WorkflowGraph,
  type WorkflowRunDetail,
  type WorkflowSaveResult,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger } from "@marion/logging";
import { Effect, Schema } from "effect";
import type { LearnedSkillDraft } from "../backend/agent/skill-learning";
import type { BrowserOperationError } from "../backend/browser-effects";
import type { BrowserUserControlHolder } from "../backend/browser-host";
import { compileTaskTeachGraph, compileTaskTeachSkill } from "../backend/task-teach/teach-compile";
import type { TeachLinuxProbe } from "../backend/task-teach/teach-linux-probe";
import { MacTeachAccessMissing } from "../backend/task-teach/teach-mac-monitor";
import { LinuxTeachObserver, type TaskTeachObserverSource } from "../backend/task-teach/teach-observers";
import type { TaskTeachRecorder } from "../backend/task-teach/teach-recorder";
import { teachKeepLockedApprovals } from "../backend/task-teach/teach-safety";

const logger = createMarionLogger("task-teach");
const TIME_CHECK_MS = 1_000;

class TaskTeachFailed extends Schema.TaggedError<TaskTeachFailed>()("TaskTeachFailed", {
  cause: Schema.Defect(),
}) {}

function refused(message: string): TaskTeachFailed {
  return new TaskTeachFailed({ cause: new Error(message) });
}

export interface TaskTeachServiceOptions {
  recorder: TaskTeachRecorder;
  browser: {
    startTeach(tabId: string, holder: BrowserUserControlHolder): Effect.Effect<void, BrowserOperationError>;
  };
  linux: { viewerOpen(agentId: string): boolean };
  mac?: TaskTeachObserverSource | undefined;
  macAllowed?: (agentId: string) => boolean;
  workflows: {
    create(input: CreateWorkflowInput, agentId?: string): Effect.Effect<WorkflowDetail, unknown>;
    get(workflowId: string): Effect.Effect<WorkflowDetail, unknown>;
    startRun(input: StartWorkflowRunInput, runInput?: string): Effect.Effect<WorkflowRunDetail, unknown>;
    run(runId: string): Effect.Effect<WorkflowRunDetail, unknown>;
    saveGraph(input: SaveWorkflowGraphInput): Effect.Effect<WorkflowSaveResult, unknown>;
  };
  skills: {
    save(agentId: string, draft: LearnedSkillDraft): Effect.Effect<{ skillId: string; revision: number }, unknown>;
  };
  agentName(agentId: string): string | null;
  state(state: TaskTeachState): void;
}

export class TaskTeachService {
  readonly #options: TaskTeachServiceOptions;
  readonly #linux = new LinuxTeachObserver();
  #stopObserver: (() => void) | null = null;
  #timer: NodeJS.Timeout | null = null;
  #endedRecordings = 0;

  constructor(options: TaskTeachServiceOptions) {
    this.#options = options;
    options.recorder.onChange((state) => {
      if (state.phase === "idle") this.#ended();
      else this.#watchTime();
      options.state(state);
    });
  }

  surfaces(): TaskTeachSurfaceInfo[] {
    return [
      { surface: "browser", available: true },
      { surface: "linux", available: true },
      { surface: "mac", available: this.#options.mac !== undefined },
    ];
  }

  state(): TaskTeachState {
    return this.#options.recorder.state();
  }

  readonly start = Effect.fn("TaskTeach.start")(function* (this: TaskTeachService, input: TaskTeachStartInput) {
    const { recorder } = this.#options;
    if (input.surface === "browser") {
      yield* this.#options.browser
        .startTeach(input.tabId, { kind: "local" })
        .pipe(
          Effect.mapError((error) => refused(String(error.cause instanceof Error ? error.cause.message : error.cause))),
        );
      return recorder.state();
    }
    if (this.#options.agentName(input.agentId) === null)
      return yield* refused(sourceText("error.backend.taskTeachAgentMissing"));
    if (recorder.isRecording() && !recorder.recordsFor(input.agentId))
      return yield* refused(sourceText("error.backend.taskTeachBusy"));
    if (input.surface === "linux") {
      if (!this.#options.linux.viewerOpen(input.agentId))
        return yield* refused(sourceText("error.computerUse.linuxControlHidden"));
      if (!recorder.isRecording()) recorder.start("linux", input.agentId);
      return recorder.state();
    }
    const mac = this.#options.mac;
    if (!mac) return yield* refused(sourceText("error.backend.taskTeachMacUnavailable"));
    if (this.#options.macAllowed && !this.#options.macAllowed(input.agentId))
      return yield* refused(sourceText("error.backend.taskTeachMacComputerUseOff"));
    const started = !recorder.isRecording() && recorder.start("mac", input.agentId);
    const endedBefore = this.#endedRecordings;
    const sameRecording = () => this.#endedRecordings === endedBefore;
    const stop = yield* mac
      .start(input.agentId, (observed) => {
        if (sameRecording()) recorder.record(observed);
      })
      .pipe(
        Effect.tapError(() => Effect.sync(() => (started && sameRecording() ? recorder.stop(false) : null))),
        Effect.mapError((error) =>
          refused(
            error instanceof MacTeachAccessMissing
              ? sourceText("error.backend.taskTeachMacAccess")
              : sourceText("error.backend.taskTeachMacUnavailable"),
          ),
        ),
      );
    if (!sameRecording()) {
      stop();
      return recorder.state();
    }
    this.#stopObserver?.();
    this.#stopObserver = stop;
    return recorder.state();
  });

  pause(): TaskTeachState {
    return this.#options.recorder.pause();
  }

  resume(): TaskTeachState {
    return this.#options.recorder.resume();
  }

  undo(): TaskTeachState {
    return this.#options.recorder.undo();
  }

  stop(save: boolean): TaskTeachDraft | null {
    return this.#options.recorder.stop(save);
  }

  recordsFor(agentId: string): boolean {
    return this.#options.recorder.recordsFor(agentId);
  }

  observeLinux(agentId: string, control: LinuxComputerControl, probe: TeachLinuxProbe | null): void {
    const { recorder } = this.#options;
    if (!recorder.recordsFor(agentId)) return;
    const observed = this.#linux.observe(control, probe);
    if (observed) recorder.record(observed);
  }

  readonly save = Effect.fn("TaskTeach.save")(function* (this: TaskTeachService, input: TaskTeachSaveInput) {
    const title = input.name.trim().slice(0, TASK_TEACH_NAME_CHARACTERS);
    if (!title) return yield* refused(sourceText("error.backend.taskTeachNameRequired"));
    if (input.steps.length === 0) return yield* refused(sourceText("error.backend.taskTeachEmpty"));
    const agentName = this.#options.agentName(input.agentId);
    if (agentName === null) return yield* refused(sourceText("error.backend.taskTeachAgentMissing"));
    const macro = { steps: input.steps.map(teachKeepLockedApprovals), parameters: input.parameters };
    const graph = compileTaskTeachGraph({ title, agentId: input.agentId, agentName, macro });
    const created = yield* this.#options.workflows
      .create({ title, graph }, input.agentId)
      .pipe(Effect.mapError((cause) => new TaskTeachFailed({ cause })));
    const skill = compileTaskTeachSkill({ title, workflowId: created.summary.id, macro });
    const saved = yield* this.#options.skills
      .save(input.agentId, { action: "create", name: title, ...skill })
      .pipe(Effect.mapError((cause) => new TaskTeachFailed({ cause })));
    logger.info("Saved a recorded task.", {
      workflowId: created.summary.id,
      skillId: saved.skillId,
      steps: input.steps.length,
      parameters: input.parameters.length,
    });
    const result: TaskTeachSaved = { workflowId: created.summary.id, skillId: saved.skillId, revision: saved.revision };
    return result;
  });

  readonly run = Effect.fn("TaskTeach.run")(function* (this: TaskTeachService, input: TaskTeachRunInput) {
    return yield* this.#options.workflows
      .startRun({ workflowId: input.workflowId, requestId: input.requestId }, JSON.stringify(input.values))
      .pipe(Effect.mapError((cause) => new TaskTeachFailed({ cause })));
  });

  readonly repair = Effect.fn("TaskTeach.repair")(function* (this: TaskTeachService, input: TaskTeachRepairInput) {
    const run = yield* this.#options.workflows
      .run(input.runId)
      .pipe(Effect.mapError((cause) => new TaskTeachFailed({ cause })));
    if (run.run.workflowId !== input.workflowId)
      return yield* refused(sourceText("error.backend.taskTeachRepairMissing"));
    const repairs = new Map<string, TaskTeachRepair>();
    for (const step of run.steps)
      for (const repair of taskTeachRunReportFrom(step.output ?? "")?.repairs ?? []) repairs.set(repair.id, repair);
    if (repairs.size === 0) return yield* refused(sourceText("error.backend.taskTeachRepairMissing"));
    const detail = yield* this.#options.workflows
      .get(input.workflowId)
      .pipe(Effect.mapError((cause) => new TaskTeachFailed({ cause })));
    const graph: WorkflowGraph = {
      ...detail.graph,
      nodes: detail.graph.nodes.map((node) => {
        const macro = node.kind === "agent" ? readTaskTeachMacro(node.fields[TASK_TEACH_MACRO_FIELD]) : null;
        if (!macro) return node;
        const steps = macro.steps.map((step) => {
          const repair = repairs.get(step.id);
          return repair && "target" in step && step.kind !== "scroll" ? { ...step, target: repair.target } : step;
        });
        return {
          ...node,
          fields: { ...node.fields, [TASK_TEACH_MACRO_FIELD]: encodeTaskTeachMacro({ ...macro, steps }) },
        };
      }),
    };
    const saved = yield* this.#options.workflows
      .saveGraph({ workflowId: input.workflowId, baseRevision: detail.revision, graph })
      .pipe(Effect.mapError((cause) => new TaskTeachFailed({ cause })));
    if (!saved.ok) return yield* refused(sourceText("error.workflow.versionMissing"));
    const result: TaskTeachRepaired = { revision: saved.revision, repaired: repairs.size };
    return result;
  });

  dispose(): void {
    this.#options.recorder.stop(false);
    this.#ended();
  }

  #watchTime(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => this.#options.recorder.checkTime(), TIME_CHECK_MS);
    this.#timer.unref?.();
  }

  #ended(): void {
    this.#endedRecordings += 1;
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
    const stop = this.#stopObserver;
    this.#stopObserver = null;
    stop?.();
  }
}
