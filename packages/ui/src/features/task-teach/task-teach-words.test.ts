import type { TaskTeachStep } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import { taskTeachAskLocked, taskTeachStepAsks, taskTeachWithAsk } from "./task-teach-words";

const click = (approval?: Extract<TaskTeachStep, { kind: "click" }>["approval"]): TaskTeachStep => ({
  id: "s1",
  surface: "browser",
  kind: "click",
  target: { role: "button", name: "Go" },
  ...(approval ? { approval } : {}),
});

describe("task teach asks first", () => {
  it("keeps spending, deletion, publishing and sending on", () => {
    for (const approval of ["spending", "deletion", "publishing", "external-send"] as const) {
      const step = click(approval);
      expect(taskTeachAskLocked(step)).toBe(true);
      expect(taskTeachStepAsks(taskTeachWithAsk(step, false), [])).toBe(true);
    }
  });

  it("lets the owner turn off the submit and no-name rules, and turn them on again", () => {
    for (const approval of ["submit", "unnamed"] as const) {
      const off = taskTeachWithAsk(click(approval), false);
      expect(off).toMatchObject({ approval, waived: [approval] });
      expect(taskTeachStepAsks(off, [])).toBe(false);
      expect(taskTeachStepAsks(taskTeachWithAsk(off, true), [])).toBe(true);
    }
  });

  it("adds and removes an approval that the owner asked for", () => {
    const on = taskTeachWithAsk(click(), true);
    expect(on).toMatchObject({ approval: "owner" });
    expect(taskTeachStepAsks(taskTeachWithAsk(on, false), [])).toBe(false);
  });
});
