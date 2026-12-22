import {
  type MarionDesktopApi,
  TASK_TEACH_IDLE_STATE,
  type TaskTeachState,
  type TaskTeachStep,
} from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";

const PREVIEW_STEPS: TaskTeachStep[] = [
  { id: "preview-open", surface: "browser", kind: "open", url: "https://example.com/contact", title: "Contact" },
  {
    id: "preview-type",
    surface: "browser",
    kind: "type",
    target: { role: "textbox", name: "Email" },
    parameter: "email",
  },
  {
    id: "preview-send",
    surface: "browser",
    kind: "click",
    target: { role: "button", name: "Send" },
    approval: "external-send",
  },
];

export function mockTaskTeach(): MarionDesktopApi["taskTeach"] {
  let state: TaskTeachState = TASK_TEACH_IDLE_STATE;
  let pausedAt = 0;
  const listeners = new Set<(state: TaskTeachState) => void>();
  const change = (next: TaskTeachState) => {
    state = next;
    for (const listener of listeners) listener(state);
    return state;
  };
  return {
    surfaces: async () => [
      { surface: "browser", available: true },
      { surface: "linux", available: true },
      { surface: "mac", available: false },
    ],
    state: async () => state,
    start: async (input) => {
      const agentId = input.surface === "browser" ? "preview-agent" : input.agentId;
      if (state.phase !== "idle") {
        if (state.agentId !== agentId) throw new Error(sourceText("error.backend.taskTeachBusy"));
        return state;
      }
      return change({
        ...TASK_TEACH_IDLE_STATE,
        phase: "recording",
        agentId,
        surface: input.surface,
        startedAt: Date.now(),
        steps: PREVIEW_STEPS,
        parameters: [{ name: "email", label: "Email", type: "email" }],
      });
    },
    pause: async () => {
      if (state.phase !== "recording") return state;
      pausedAt = Date.now();
      return change({ ...state, phase: "paused" });
    },
    resume: async () => {
      if (state.phase !== "paused") return state;
      return change({ ...state, phase: "recording", pausedMs: state.pausedMs + Date.now() - pausedAt });
    },
    undo: async () => {
      if (state.steps.length === 0) return state;
      const steps = state.steps.slice(0, -1);
      const typed = new Set(steps.flatMap((step) => (step.kind === "type" ? [step.parameter] : [])));
      return change({
        ...state,
        steps,
        parameters: state.parameters.filter((parameter) => typed.has(parameter.name)),
      });
    },
    stop: async ({ save }) => {
      const draft =
        save && state.agentId
          ? {
              surfaces: state.surface ? [state.surface] : [],
              agentId: state.agentId,
              steps: state.steps,
              parameters: state.parameters,
            }
          : null;
      change(TASK_TEACH_IDLE_STATE);
      return draft;
    },
    save: async () => ({ workflowId: "preview-task", skillId: "preview-task-skill", revision: 1 }),
    run: async () => {
      throw new Error("The preview cannot run a recorded task.");
    },
    repair: async () => ({ revision: 2, repaired: 1 }),
    onChanged: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onProgress: () => () => undefined,
  };
}
