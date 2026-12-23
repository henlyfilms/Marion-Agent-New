import { WaitingMessage } from "@marion-code/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { MARION_SERVERS_ROUTE, refuseCaller } from "./marionServersHttp.ts";
import * as WaitingMessages from "./WaitingMessages.ts";

const NO_STORE = { "cache-control": "no-store" };
/** Room for a few full-size pictures. */
const BODY_LIMIT = 64 * 1024 * 1024;

const answer = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

const route = <S extends Schema.ConstraintDecoder<unknown>>(
  action: string,
  input: S,
  handle: (value: S["Type"]) => Effect.Effect<unknown, WaitingMessages.WaitingMessagesError>,
) => {
  const decode = Schema.decodeUnknownOption(input);
  return HttpRouter.add(
    "POST",
    `${MARION_SERVERS_ROUTE}/waiting/${action}`,
    Effect.gen(function* () {
      const refused = yield* refuseCaller();
      if (refused !== null) return refused;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = decode(
        yield* request.json.pipe(
          Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(BODY_LIMIT)),
          Effect.orElseSucceed(() => undefined),
        ),
      );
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

const encodeMessages = Schema.encodeSync(Schema.Array(WaitingMessage));

export const layer = Layer.unwrap(
  Effect.map(WaitingMessages.WaitingMessages, (waiting) =>
    Layer.mergeAll(
      route("list", Schema.Struct({}), () => waiting.list.pipe(Effect.map(encodeMessages))),
      route("save", Schema.Struct({ message: WaitingMessage }), ({ message }) =>
        waiting.save(message),
      ),
      route(
        "remove",
        Schema.Struct({ messageId: WaitingMessage.fields.messageId }),
        ({ messageId }) => waiting.remove(messageId),
      ),
    ),
  ),
).pipe(Layer.provide(WaitingMessages.layer));
