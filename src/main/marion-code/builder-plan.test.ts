import { describe, expect, it } from "vitest";
import { builderPlan } from "./builder-thread-runs";
import type { MarionCodeTurnItem } from "./marion-code-wire";

function todo(id: string, steps: MarionCodeTurnItem["steps"], explanation?: string | null): MarionCodeTurnItem {
  return {
    id,
    runId: "run-1",
    type: "todo_list",
    status: "running",
    ...(steps ? { steps } : {}),
    ...(explanation === undefined ? {} : { explanation }),
  };
}

describe("builder plan", () => {
  it("maps the last todo list of a builder run to a plan", () => {
    const plan = builderPlan([
      todo("plan-1", [{ id: "a", text: "Old step", status: "pending" }]),
      { id: "command-1", runId: "run-1", type: "command_execution", status: "completed" },
      todo(
        "plan-2",
        [
          { id: "a", text: "Read the code", status: "completed" },
          { id: "b", text: "Fix the bug", status: "running" },
          { id: "c", text: "Run the tests", status: "pending" },
        ],
        "  Fix the phone layout  ",
      ),
    ]);
    expect(plan).toEqual({
      explanation: "Fix the phone layout",
      steps: [
        { id: "a", text: "Read the code", status: "completed" },
        { id: "b", text: "Fix the bug", status: "inProgress" },
        { id: "c", text: "Run the tests", status: "pending" },
      ],
    });
  });

  it("gives no plan when no todo list has steps", () => {
    expect(builderPlan([todo("plan-1", []), todo("plan-2", undefined)])).toBeNull();
    expect(builderPlan([])).toBeNull();
  });

  it("shows an unknown step status as pending", () => {
    expect(builderPlan([todo("plan-1", [{ id: "a", text: "Wait", status: "blocked" }], null)])?.steps).toEqual([
      { id: "a", text: "Wait", status: "pending" },
    ]);
  });
});
