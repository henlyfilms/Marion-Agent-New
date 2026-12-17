import type { TaskTeachParameter, TaskTeachStep } from "@marion/contracts/ipc";
import { readTaskTeachMacro } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import { compileTaskTeachGraph, compileTaskTeachSkill, teachMacroParts } from "./teach-compile";
import { replayTaskTeach, type TaskTeachDriver, type TaskTeachSelector } from "./teach-replay";

const STEPS: TaskTeachStep[] = [
  { id: "s1", surface: "browser", tab: 0, kind: "open", url: "https://shop.test/form" },
  {
    id: "s2",
    surface: "browser",
    tab: 0,
    kind: "type",
    target: { testId: "name-field", role: "textbox", name: "Name", css: "#name" },
    parameter: "name",
  },
  {
    id: "s3",
    surface: "browser",
    tab: 0,
    kind: "type",
    target: { role: "textbox", name: "Password", css: "#pw" },
    parameter: "password",
  },
  { id: "s4", surface: "browser", tab: 0, kind: "click", target: { role: "button", name: "Next", css: "#next" } },
  {
    id: "s5",
    surface: "browser",
    tab: 0,
    kind: "click",
    target: { role: "button", name: "Send", css: "#send" },
    approval: "external-send",
  },
];

const PARAMETERS: TaskTeachParameter[] = [
  { name: "name", label: "Name", type: "text", example: "Ada" },
  { name: "password", label: "Password", type: "secret" },
];

function fakeDriver(present: (selector: TaskTeachSelector) => boolean) {
  const acts: string[] = [];
  const driver: TaskTeachDriver = {
    surface: "browser",
    place: () => "tab-1",
    open: () => Effect.succeed(true),
    tab: () => Effect.succeed(true),
    find: (_step, selector) => Effect.succeed(present(selector)),
    act: (step, selector, value) =>
      Effect.sync(() => {
        acts.push(`${step.id}:${selector.kind}:${value ?? ""}`);
        return true;
      }),
    key: () => Effect.succeed(true),
    scroll: () => Effect.succeed(true),
    reached: () => Effect.succeed(true),
    recapture: () => Effect.succeed({ role: "button", name: "Next step", css: "#next-2" }),
  };
  return { acts, driver };
}

describe("task teach replay", () => {
  it("replays stable steps with no agent and skips the secret", async () => {
    const { acts, driver } = fakeDriver(() => true);
    let asked = 0;
    const result = await Effect.runPromise(
      replayTaskTeach(
        STEPS,
        PARAMETERS,
        { name: "Grace" },
        {
          driver: () => driver,
          askAgent: () => Effect.sync(() => ++asked > 0),
          progress: () => undefined,
        },
      ),
    );
    expect(result.ok).toBe(true);
    expect(asked).toBe(0);
    expect(acts).toEqual(["s2:testId:Grace", "s4:role:", "s5:role:"]);
    expect(result.report.steps.find((step) => step.id === "s3")?.status).toBe("skipped");
  });

  it("uses the next selector when the first one drifted", async () => {
    const { acts, driver } = fakeDriver((selector) => selector.kind !== "testId");
    const result = await Effect.runPromise(
      replayTaskTeach(
        STEPS,
        PARAMETERS,
        { name: "Grace" },
        {
          driver: () => driver,
          askAgent: () => Effect.succeed(false),
          progress: () => undefined,
        },
      ),
    );
    expect(result.ok).toBe(true);
    expect(acts[0]).toBe("s2:role:Grace");
    expect(result.report.steps.find((step) => step.id === "s2")).toEqual({ id: "s2", status: "done", via: "role" });
  });

  it("asks the agent for one moved step, then goes on and offers the repair", async () => {
    const moved = (selector: TaskTeachSelector) =>
      (selector.kind === "role" && selector.name === "Next") || (selector.kind === "css" && selector.css === "#next");
    const { acts, driver } = fakeDriver((selector) => !moved(selector));
    const asked: string[] = [];
    const result = await Effect.runPromise(
      replayTaskTeach(
        STEPS,
        PARAMETERS,
        { name: "Grace" },
        {
          driver: () => driver,
          askAgent: (step) =>
            Effect.sync(() => {
              asked.push(step.id);
              return true;
            }),
          progress: () => undefined,
        },
      ),
    );
    expect(result.ok).toBe(true);
    expect(asked).toEqual(["s4"]);
    expect(acts.some((entry) => entry.startsWith("s5:"))).toBe(true);
    expect(result.report.steps.find((step) => step.id === "s4")?.status).toBe("fallback");
    expect(result.report.repairs).toEqual([
      { id: "s4", target: { role: "button", name: "Next step", css: "#next-2" } },
    ]);
  });

  it("stops at a failed act and never retries it", async () => {
    const { driver } = fakeDriver(() => true);
    const failing: TaskTeachDriver = { ...driver, act: () => Effect.succeed(false) };
    const result = await Effect.runPromise(
      replayTaskTeach(
        STEPS,
        PARAMETERS,
        { name: "Grace" },
        {
          driver: () => failing,
          askAgent: () => Effect.succeed(true),
          progress: () => undefined,
        },
      ),
    );
    expect(result).toMatchObject({ ok: false, failedStep: "s2" });
  });
});

describe("task teach compile", () => {
  it("puts an approval before the secret and the send step", () => {
    const parts = teachMacroParts(STEPS, PARAMETERS);
    expect(parts.map((part) => [part.from, part.to])).toEqual([
      [0, 2],
      [2, 4],
      [4, 5],
    ]);
    const graph = compileTaskTeachGraph({
      title: "Order form",
      agentId: "agent-1",
      agentName: "Ada",
      macro: { steps: STEPS, parameters: PARAMETERS },
    });
    expect(graph.nodes.map((node) => node.kind)).toEqual([
      "trigger",
      "agent",
      "approval",
      "agent",
      "approval",
      "agent",
    ]);
    const macroNode = graph.nodes.find((node) => node.kind === "agent");
    expect(readTaskTeachMacro(macroNode?.fields.macro)?.steps).toHaveLength(5);
  });

  it("writes a skill with inputs, steps and how to run the macro", () => {
    const skill = compileTaskTeachSkill({
      title: "Order form",
      workflowId: "wf-1",
      macro: { steps: STEPS, parameters: PARAMETERS },
    });
    expect(skill.instructions).toContain("run_workflow");
    expect(skill.instructions).toContain("wf-1");
    expect(skill.instructions).toContain("{{name}}");
    expect(skill.instructions).not.toContain("Grace");
  });
});
