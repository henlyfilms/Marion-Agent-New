import type { TaskTeachRunProgress, TaskTeachSurface } from "@marion/contracts/ipc";
import { sourceText } from "@marion/i18n/source";
import { Effect } from "effect";
import type { ComputerRuntimeShape } from "../linux-computer/computer-runtime";
import type { WorkflowMacroRunner } from "../workflows/workflow-macro";
import { teachAgentStepText, teachStepWords } from "./teach-compile";
import { type TeachBrowserHost, type TeachBrowserSession, teachBrowserDriver, teachLinuxDriver } from "./teach-drivers";
import { type MacTeachPort, teachMacDriver } from "./teach-mac-monitor";
import { replayTaskTeach, type TaskTeachDriver } from "./teach-replay";

const KEPT_SESSIONS = 50;

export interface TaskTeachMacroRunnerOptions {
  browser: () => TeachBrowserHost | null;
  computer: (agentId: string) => ComputerRuntimeShape | null;
  mac?: (agentId: string) => MacTeachPort | "off" | null;
  progress(progress: TaskTeachRunProgress): void;
}

export function taskTeachMacroRunner(options: TaskTeachMacroRunnerOptions): WorkflowMacroRunner {
  const sessions = new Map<string, TeachBrowserSession>();
  return (request) =>
    Effect.gen(function* () {
      const session = sessions.get(request.runId) ?? { threadId: `task-teach:${request.runId}`, tabs: new Map() };
      sessions.delete(request.runId);
      sessions.set(request.runId, session);
      const oldest = sessions.keys().next().value;
      if (sessions.size > KEPT_SESSIONS && oldest !== undefined) sessions.delete(oldest);
      const { steps, parameters } = request.macro;
      const mac = options.mac?.(request.agentId) ?? null;
      const blocked = steps.slice(request.from, request.to).find((step) => step.surface === "mac");
      if (mac === "off" && blocked)
        return {
          ok: false,
          failedStep: blocked.id,
          report: { steps: [{ id: blocked.id, status: "failed" as const }], repairs: [] },
          ask: null,
          error: sourceText("error.workflow.taskMacComputerUseOff"),
        };
      const browser = options.browser();
      const computer = options.computer(request.agentId);
      const drivers: Record<TaskTeachSurface, TaskTeachDriver | null> = {
        browser: browser ? teachBrowserDriver(browser, request.agentId, session) : null,
        linux: computer ? teachLinuxDriver(computer, request.agentId) : null,
        mac: mac && mac !== "off" ? teachMacDriver(mac, steps) : null,
      };
      const result = yield* replayTaskTeach(
        steps,
        parameters,
        request.values,
        {
          driver: (surface) => drivers[surface],
          askAgent: (step, place, value, approved) =>
            request.askAgent(
              teachAgentStepText(step, teachStepWords(step, parameters), place, value, approved),
              step.id,
            ),
          approved: request.approved,
          progress: (report, current) =>
            options.progress({ workflowId: request.workflowId, runId: request.runId, report, current }),
        },
        { from: request.from, to: request.to },
      );
      if ((!result.ok && !result.ask) || request.to >= steps.length) sessions.delete(request.runId);
      return result;
    });
}
