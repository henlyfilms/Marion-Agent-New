import { formatLiveWorkElapsed, shouldRenderWorkCard } from "@marion/ui/features/conversation/AgentActivity";
import type { AgentStep } from "@marion/ui/features/conversation/AgentSteps";
import { describe, expect, it } from "vitest";

describe("unified agent work card helpers", () => {
  it("never renders a work card for 0-step text-only turns", () => {
    expect(shouldRenderWorkCard(undefined)).toBe(false);
    expect(shouldRenderWorkCard(null)).toBe(false);
    expect(shouldRenderWorkCard([])).toBe(false);
  });

  it("renders a work card when one or more steps are present", () => {
    const steps: AgentStep[] = [
      { id: "s1", kind: "progress", text: "Checking repository state…" },
      { id: "s2", kind: "thinking", text: "Comparing branches" },
    ];
    expect(shouldRenderWorkCard(steps)).toBe(true);
  });

  it("formats live work elapsed durations cleanly", () => {
    expect(formatLiveWorkElapsed(0)).toBe("0s");
    expect(formatLiveWorkElapsed(1_200)).toBe("1s");
    expect(formatLiveWorkElapsed(59_900)).toBe("59s");
    expect(formatLiveWorkElapsed(65_000)).toBe("1m 05s");
    expect(formatLiveWorkElapsed(125_400)).toBe("2m 05s");
  });
});
