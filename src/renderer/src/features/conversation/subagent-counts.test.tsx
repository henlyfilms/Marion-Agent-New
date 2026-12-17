import type { ConversationSubagent, ConversationWorkRun } from "@marion/contracts/ipc";
import { SubagentGroup } from "@marion/ui/features/conversation/Subagents";
import { WorkRunCard } from "@marion/ui/features/conversation/WorkRunCard";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";

function subagent(id: string, status: ConversationSubagent["status"]): ConversationSubagent {
  return {
    id,
    title: `Task ${id}`,
    agentType: null,
    prompt: null,
    status,
    startedAt: "2026-12-17T08:00:00.000Z",
    endedAt: "2026-12-17T08:01:00.000Z",
    steps: [],
    error: null,
  };
}

afterEach(() => vi.useRealTimers());

describe("finished subagent counts", () => {
  it("counts a stopped subagent as stopped, not as done", () => {
    render(() => (
      <SubagentGroup
        subagents={[subagent("a", "completed"), subagent("b", "stopped"), subagent("c", "failed")]}
        onOpen={() => undefined}
      />
    ));
    const header = screen.getByRole("button", { expanded: false });
    expect(header.textContent).toContain("1 done");
    expect(header.textContent).toContain("1 failed");
    expect(header.textContent).toContain("1 stopped");
    expect(header.textContent).not.toContain("2 done");
  });
});

describe("work card stop button", () => {
  it("clears its retry timer when the card goes away", () => {
    vi.useFakeTimers();
    const run: ConversationWorkRun = {
      id: "run-stop",
      kind: "coder",
      provider: "codex",
      title: "Fix the build",
      status: "running",
      startedAt: new Date(Date.now() - 5_000).toISOString(),
      endedAt: null,
      model: "gpt-6.2-sol",
      effort: "medium",
      url: null,
      folder: null,
      error: null,
      steps: [],
    };
    const view = render(() => <WorkRunCard run={run} onStop={() => undefined} />);
    const before = vi.getTimerCount();
    fireEvent.click(screen.getByRole("button", { name: "Stop this Builder" }));
    flush();
    expect(vi.getTimerCount()).toBe(before + 1);
    view.unmount();
    flush();
    expect(vi.getTimerCount()).toBe(0);
  });
});
