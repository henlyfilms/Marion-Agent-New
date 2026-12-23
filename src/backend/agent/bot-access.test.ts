import { Deferred, Effect, Fiber } from "effect";
import { describe, expect, it, vi } from "vitest";
import type { ToolApprovalDecision } from "./attention-registry";
import { type AccessAsk, BotAccessAsks } from "./bot-access";

function access(change: Partial<AccessAsk> = {}) {
  const grant = vi.fn(() => Effect.void);
  return {
    grant,
    ask: {
      agentId: "a",
      turnId: "t1",
      data: "gmail" as const,
      card: () => Effect.succeed("accept" as const),
      grant,
      ...change,
    },
  };
}

describe("access that a bot asks for", () => {
  it("is given only by a yes on the card", async () => {
    const yes = access();
    expect(await Effect.runPromise(new BotAccessAsks().ask(yes.ask))).toBe("given");
    expect(yes.grant).toHaveBeenCalledOnce();
    for (const decision of ["decline", "cancel"] as const) {
      const no = access({ card: () => Effect.succeed(decision) });
      expect(await Effect.runPromise(new BotAccessAsks().ask(no.ask))).toBe(decision);
      expect(no.grant).not.toHaveBeenCalled();
    }
  });

  it("is not given when it cannot be saved", async () => {
    const { ask } = access({ grant: () => Effect.fail("disk") });
    expect(await Effect.runPromise(new BotAccessAsks().ask(ask))).toBe("failed");
  });

  it("shows one card for calls at the same time and does not ask again after a no in the same turn", async () => {
    const asks = new BotAccessAsks();
    const click = Deferred.makeUnsafe<ToolApprovalDecision>();
    const card = vi.fn(() => Deferred.await(click));
    const both = Effect.runFork(
      Effect.all([asks.ask(access({ card }).ask), asks.ask(access({ card }).ask)], { concurrency: 2 }),
    );
    await vi.waitFor(() => expect(card).toHaveBeenCalled());
    Deferred.doneUnsafe(click, Effect.succeed("decline"));
    expect(await Effect.runPromise(Fiber.join(both))).toEqual(["decline", "decline"]);
    expect(await Effect.runPromise(asks.ask(access({ card }).ask))).toBe("decline");
    expect(card).toHaveBeenCalledOnce();
    await Effect.runPromise(asks.ask(access({ card, data: "billing" }).ask));
    await Effect.runPromise(asks.ask(access({ card, turnId: "t2" }).ask));
    expect(card).toHaveBeenCalledTimes(3);
  });

  it("frees the other calls when the first one stops", async () => {
    const asks = new BotAccessAsks();
    const first = Effect.runFork(asks.ask(access({ card: () => Effect.never }).ask));
    const second = Effect.runFork(asks.ask(access().ask));
    await Effect.runPromise(Fiber.interrupt(first));
    expect(await Effect.runPromise(Fiber.join(second))).toBe("cancel");
  });
});
