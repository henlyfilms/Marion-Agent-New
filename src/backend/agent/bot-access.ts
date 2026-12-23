import { Deferred, Effect, Result } from "effect";
import type { ToolApprovalDecision } from "./attention-registry";
import type { ToolOperationFailed } from "./tool-operation";

export type AccessAnswer = "given" | "failed" | Exclude<ToolApprovalDecision, "accept">;

export interface AccessAsk {
  agentId: string;
  turnId: string;
  data: "billing" | "gmail";
  card: () => Effect.Effect<ToolApprovalDecision, ToolOperationFailed>;
  grant: () => Effect.Effect<unknown, unknown>;
}

export const ACCESS_REFUSED: Record<Exclude<AccessAnswer, "given">, string> = {
  decline:
    "The user did not give this agent access. Do not ask again for this request, and do not try another way to read this data.",
  cancel: "Nobody answered the access card, so this agent has no access. Tell the user that they can ask again.",
  failed: "The user agreed, but Marion Agent could not save the access. Tell the user to ask again.",
};

export class BotAccessAsks {
  readonly #asks = new Map<string, { turnId: string; answer: Deferred.Deferred<AccessAnswer> }>();

  readonly ask = Effect.fn("BotAccessAsks.ask")(function* (this: BotAccessAsks, ask: AccessAsk) {
    const key = `${ask.agentId}:${ask.data}`;
    const open = this.#asks.get(key);
    if (open?.turnId === ask.turnId) return yield* Deferred.await(open.answer);
    const answer = Deferred.makeUnsafe<AccessAnswer>();
    this.#asks.set(key, { turnId: ask.turnId, answer });
    return yield* this.#answer(ask).pipe(
      Effect.tap((given) => Effect.sync(() => Deferred.doneUnsafe(answer, Effect.succeed(given)))),
      Effect.ensuring(Effect.sync(() => Deferred.doneUnsafe(answer, Effect.succeed("cancel")))),
    );
  }).bind(this);

  readonly #answer = Effect.fn("BotAccessAsks.answer")(function* (ask: AccessAsk): Effect.fn.Return<AccessAnswer> {
    const decision = yield* Effect.result(ask.card());
    if (Result.isFailure(decision)) return "failed";
    if (decision.success !== "accept") return decision.success;
    return Result.isSuccess(yield* Effect.result(ask.grant())) ? "given" : "failed";
  });
}
