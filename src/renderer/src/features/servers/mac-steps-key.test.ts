import type { MacStep } from "@marion/contracts/ipc";
import { expect, it } from "vitest";
import { macStepsKey } from "./mac-steps-key";

const STEP: MacStep = {
  id: "one",
  computerId: "laptop",
  computerName: "Laptop",
  agentId: "agent",
  agentName: "Night Owl",
  command: "ls",
  folder: null,
  reason: "Look",
  state: "open",
};
const OTHER: MacStep = { ...STEP, id: "two", command: "rm -r old" };

it("changes when a card comes, goes, moves or becomes a different one, so that the buttons wait again", () => {
  const key = macStepsKey([STEP, OTHER]);
  expect(macStepsKey([{ ...STEP }, { ...OTHER }])).toBe(key);
  for (const steps of [
    [STEP],
    [OTHER, STEP],
    [STEP, OTHER, { ...STEP, id: "three" }],
    [{ ...STEP, state: "running" as const }, OTHER],
    [{ ...STEP, command: "rm" }, OTHER],
  ])
    expect(macStepsKey(steps)).not.toBe(key);
});
