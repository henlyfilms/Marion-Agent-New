import { DecidedMacStep, MacStepDecision, MacStepRef } from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as DecidedMacSteps from "./DecidedMacSteps.ts";
import { MARION_SERVERS_ROUTE, refuseCaller } from "./marionServersHttp.ts";

const answer = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: { "cache-control": "no-store" } });

/**
 * The only way to run a step on this Mac: the window in Marion Agent sends the text that its card
 * showed. Another computer has no way in, and never sends the text here itself.
 */
const route = <S extends Schema.ConstraintDecoder<unknown>>(
  action: string,
  input: S,
  handle: (value: S["Type"]) => Effect.Effect<unknown, DecidedMacSteps.DecidedMacStepsError>,
) => {
  const decode = Schema.decodeUnknownOption(input);
  return HttpRouter.add(
    "POST",
    `${MARION_SERVERS_ROUTE}/step/${action}`,
    Effect.gen(function* () {
      const refused = yield* refuseCaller();
      if (refused !== null) return refused;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = decode(yield* Effect.orElseSucceed(request.json, () => undefined));
      if (Option.isNone(body)) {
        return answer({ message: "The request is not valid.", problem: null }, 400);
      }
      return yield* handle(body.value).pipe(
        Effect.map((result) => answer({ result: result ?? null })),
        Effect.catch(({ message }) => Effect.succeed(answer({ message, problem: null }, 500))),
      );
    }),
  );
};

const encodeStep = Schema.encodeSync(DecidedMacStep);
const encodeSteps = Schema.encodeSync(Schema.Array(DecidedMacStep));

export const layerRoutes = Layer.unwrap(
  Effect.map(DecidedMacSteps.DecidedMacSteps, (steps) =>
    Layer.mergeAll(
      route("decide", MacStepDecision, (decision) =>
        steps.decide(decision).pipe(Effect.map(encodeStep)),
      ),
      route("list", Schema.Struct({}), () => steps.list.pipe(Effect.map(encodeSteps))),
      route("stop", MacStepRef, steps.stop),
      route("reported", MacStepRef, steps.reported),
    ),
  ),
);

export const layer = layerRoutes.pipe(Layer.provide(DecidedMacSteps.layer));
