import { ContextUsageMeter } from "@marion/ui/features/conversation/ContextUsage";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";

const USAGE = { usedTokens: 40_000, windowTokens: 1_000_000, nativeManaged: false, compacting: false };

describe("context meter after the one automatic compaction", () => {
  it("drops the automatic compaction mark and keeps Compact now", async () => {
    render(() => (
      <ContextUsageMeter
        usage={{ ...USAGE, autoCompactAt: null, autoCompactUsed: true }}
        compact={() => Promise.resolve()}
      />
    ));
    fireEvent.click(screen.getByRole("button", { name: "Context 4% full" }));
    expect(await screen.findByText(/This chat used its one automatic compaction/u)).toBeTruthy();
    expect(screen.queryByText(/compacts automatically at/u)).toBeNull();
    expect(screen.getByRole("button", { name: "Compact now" })).toBeTruthy();
  });

  it("shows the automatic compaction mark before it is used", async () => {
    render(() => <ContextUsageMeter usage={{ ...USAGE, autoCompactAt: 0.075 }} compact={() => Promise.resolve()} />);
    fireEvent.click(screen.getByRole("button", { name: "Context 4% full" }));
    expect(await screen.findByText("Context compacts automatically at 7.5%.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Compact now" })).toBeTruthy();
  });

  it("offers no Compact now for an agent that cannot compact", async () => {
    render(() => <ContextUsageMeter usage={{ ...USAGE, autoCompactAt: null }} compact={() => Promise.resolve()} />);
    fireEvent.click(screen.getByRole("button", { name: "Context 4% full" }));
    expect(await screen.findByText("This agent does not compact its context.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Compact now" })).toBeNull();
  });
});
