import {
  ChatMoveId,
  ChatMovePreview,
  ChatMoveProgress,
  ChatMoveRequest,
  ThreadId,
} from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { MARION_SERVERS_ROUTE, refuseCaller } from "../marionServersHttp.ts";
import * as ChatMoveBroker from "./ChatMoveBroker.ts";
import type { ChatMoveError } from "./chatMovePackage.ts";

const NO_STORE = { "cache-control": "no-store" };
const answer = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const route = <
  I extends Schema.ConstraintDecoder<unknown>,
  O extends Schema.ConstraintEncoder<unknown>,
>(
  action: string,
  input: I,
  output: O,
  handle: (value: I["Type"]) => Effect.Effect<O["Type"], ChatMoveError>,
) => {
  const decode = Schema.decodeUnknownOption(input);
  const encode = Schema.encodeSync(output);
  return HttpRouter.add(
    "POST",
    `${MARION_SERVERS_ROUTE}/move/${action}`,
    Effect.gen(function* () {
      const refused = yield* refuseCaller();
      if (refused !== null) return refused;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = decode(yield* Effect.orElseSucceed(request.json, () => undefined));
      if (Option.isNone(body)) {
        return answer({ message: "The request is not valid.", problem: null }, 400);
      }
      return yield* handle(body.value).pipe(
        Effect.map((result) => answer({ result: encode(result) })),
        Effect.catch(({ message, reason }) =>
          Effect.succeed(answer({ message, problem: reason }, 409)),
        ),
      );
    }),
  );
};

export const layer = Layer.unwrap(
  Effect.map(ChatMoveBroker.ChatMoveBroker, (broker) =>
    Layer.mergeAll(
      route("check", ChatMoveRequest, ChatMovePreview, broker.preview),
      route("start", ChatMoveRequest, ChatMoveProgress, broker.begin),
      route(
        "status",
        Schema.Struct({ threadId: ThreadId }),
        Schema.NullOr(ChatMoveProgress),
        ({ threadId }) => broker.status(threadId),
      ),
      route("cancel", Schema.Struct({ moveId: ChatMoveId }), ChatMoveProgress, ({ moveId }) =>
        broker.cancel(moveId),
      ),
      route("open-here", Schema.Struct({ moveId: ChatMoveId }), ChatMoveProgress, ({ moveId }) =>
        broker.openHere(moveId),
      ),
      route("ended", Schema.Struct({}), Schema.Array(ChatMoveProgress), broker.ended),
      route("told", Schema.Struct({ moveId: ChatMoveId }), Schema.Null, ({ moveId }) =>
        Effect.as(broker.told(moveId), null),
      ),
    ),
  ),
);
