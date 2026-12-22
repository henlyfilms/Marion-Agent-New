import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

import * as Orchestrator from "./Orchestrator.ts";

const CHECK_EVERY = "2 seconds";

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    yield* orchestrator.resumeDesktopReplies.pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not check the waiting replies of desktop threads.", { cause }),
      ),
      Effect.repeat(Schedule.spaced(CHECK_EVERY)),
      Effect.forkScoped,
    );
  }),
);
