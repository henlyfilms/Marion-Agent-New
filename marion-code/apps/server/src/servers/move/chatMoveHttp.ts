import {
  AuthAccessTokenResult,
  AuthAccessTokenType,
  AuthAccessWriteScope,
  AuthEnvironmentBootstrapTokenType,
  AuthTokenExchangeGrantType,
  ChatMoveId,
} from "@marion-code/contracts";
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import {
  HttpClient,
  HttpClientRequest,
  type HttpClientResponse,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import { allowLongUpload } from "../../httpResponseErrorGuard.ts";
import { requestUrl } from "../../requestUrl.ts";
import * as ChatMove from "./ChatMove.ts";
import { ChatMoveError } from "./chatMovePackage.ts";
import { CHAT_MOVE_ACTIONS, type ChatMoveSide } from "./chatMoveSide.ts";

export const CHAT_MOVE_ROUTE = "/api/marion-agent/chat-move";
const HEADERS = { "cache-control": "no-store", "x-content-type-options": "nosniff" };

type Action = keyof typeof CHAT_MOVE_ACTIONS;

const answer = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: HEADERS });
const failure = (error: ChatMoveError) =>
  answer({ reason: error.reason, message: error.message }, 409);

/**
 * A chat holds everything the owner said, so only the Mac that manages this computer may move it.
 * It proves that through SSH: only a program on this computer can make the code that it signs in with.
 */
const refuseCaller = Effect.fn("chatMoveHttp.refuseCaller")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (Option.isNone(session)) return answer({ message: "Sign in first." }, 401);
  return session.value.subject === EnvironmentAuth.SSH_OWNER_SUBJECT &&
    session.value.scopes.includes(AuthAccessWriteScope)
    ? null
    : answer({ message: "Only Marion Agent on the Mac of the owner can move a chat." }, 403);
});

const route = <Name extends Action>(
  name: Name,
  handle: (
    input: (typeof CHAT_MOVE_ACTIONS)[Name]["input"]["Type"],
  ) => Effect.Effect<unknown, ChatMoveError>,
) => {
  const { input, output } = CHAT_MOVE_ACTIONS[name];
  const decode = Schema.decodeUnknownOption(
    input as Schema.ConstraintDecoder<(typeof CHAT_MOVE_ACTIONS)[Name]["input"]["Type"]>,
  );
  const encode = Schema.encodeUnknownSync(output as Schema.ConstraintEncoder<unknown>);
  return HttpRouter.add(
    "POST",
    `${CHAT_MOVE_ROUTE}/${name}`,
    Effect.gen(function* () {
      const refused = yield* refuseCaller();
      if (refused !== null) return refused;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = decode(yield* Effect.orElseSucceed(request.json, () => undefined));
      if (Option.isNone(body)) return answer({ message: "The request is not valid." }, 400);
      return yield* handle(body.value).pipe(
        Effect.map((result) => answer({ result: encode(result ?? null) })),
        Effect.catch((error) => Effect.succeed(failure(error))),
      );
    }),
  );
};

const decodeMoveId = Schema.decodeUnknownOption(ChatMoveId);
const partOf = Effect.fn("chatMoveHttp.partOf")(function* () {
  const url = requestUrl(yield* HttpServerRequest.HttpServerRequest);
  const query = Option.getOrNull(url)?.searchParams;
  const moveId = Option.getOrNull(decodeMoveId(query?.get("move")));
  return moveId === null ? null : { moveId, name: query?.get("name") ?? "" };
});

export const layer = Layer.unwrap(
  Effect.map(ChatMove.ChatMove, (move) =>
    Layer.mergeAll(
      route("check", move.check),
      route("prepare", move.prepare),
      route("seal", move.seal),
      route("finish", move.finish),
      route("release", move.release),
      route("describe", move.describe),
      route("begin", move.begin),
      route("commit", move.commit),
      route("status", move.status),
      route("cancel", move.cancel),
      HttpRouter.add(
        "GET",
        `${CHAT_MOVE_ROUTE}/part`,
        Effect.gen(function* () {
          const refused = yield* refuseCaller();
          if (refused !== null) return refused;
          const part = yield* partOf();
          if (part === null) return answer({ message: "The request is not valid." }, 400);
          const { moveId, name } = part;
          return HttpServerResponse.stream(move.readPart(moveId, name), {
            contentType: "application/octet-stream",
            headers: { ...HEADERS, "cache-control": "no-store, no-transform" },
          });
        }),
      ),
      HttpRouter.add(
        "PUT",
        `${CHAT_MOVE_ROUTE}/part`,
        Effect.gen(function* () {
          const refused = yield* refuseCaller();
          if (refused !== null) return refused;
          const part = yield* partOf();
          if (part === null) return answer({ message: "The request is not valid." }, 400);
          const { moveId, name } = part;
          const request = yield* HttpServerRequest.HttpServerRequest;
          allowLongUpload(NodeHttpServerRequest.toIncomingMessage(request));
          return yield* move.writePart(moveId, name, request.stream).pipe(
            Effect.as(answer({ result: null })),
            Effect.catch((error) => Effect.succeed(failure(error))),
          );
        }),
      ),
    ),
  ),
);

export interface ChatMoveConnection {
  readonly baseUrl: string;
  readonly token: string;
}

const Failure = Schema.Struct({
  reason: ChatMoveError.fields.reason,
  message: Schema.String,
});
const decodeFailure = Schema.decodeUnknownOption(Failure);
const decodeToken = Schema.decodeUnknownEffect(AuthAccessTokenResult);

const lost = () =>
  new ChatMoveError({
    reason: "unreachable",
    message: "The other computer does not answer. Marion tries again.",
  });

/** Trades the one-time code from SSH for a session with the rights of the owner. */
export const openConnection = Effect.fn("chatMoveHttp.openConnection")(function* (
  baseUrl: string,
  pairingToken: string,
) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* client.execute(
    HttpClientRequest.post(new URL("/oauth/token", baseUrl)).pipe(
      HttpClientRequest.bodyUrlParams({
        grant_type: AuthTokenExchangeGrantType,
        subject_token: pairingToken,
        subject_token_type: AuthEnvironmentBootstrapTokenType,
        requested_token_type: AuthAccessTokenType,
        client_label: "Marion Agent on the Mac",
        client_device_type: "desktop",
      }),
    ),
  );
  const { access_token: token } = yield* decodeToken(yield* response.json);
  return { baseUrl, token } satisfies ChatMoveConnection;
}, Effect.mapError(lost));

/** Another computer, asked through its SSH tunnel. */
export const makeRemoteSide = (
  client: HttpClient.HttpClient,
  connect: (fresh: boolean) => Effect.Effect<ChatMoveConnection, ChatMoveError>,
): ChatMoveSide => {
  const execute = Effect.fnUntraced(function* (
    build: (baseUrl: string) => HttpClientRequest.HttpClientRequest,
  ) {
    const attempt = (fresh: boolean) =>
      Effect.flatMap(connect(fresh), ({ baseUrl, token }) =>
        client.execute(build(baseUrl).pipe(HttpClientRequest.bearerToken(token))),
      ).pipe(Effect.mapError((error) => (Schema.is(ChatMoveError)(error) ? error : lost())));
    const first = yield* attempt(false).pipe(
      Effect.catchIf(
        ({ reason }) => reason === "unreachable",
        () => Effect.succeed(null),
      ),
    );
    return first === null || first.status === 401 ? yield* attempt(true) : first;
  });

  const reject = Effect.fnUntraced(function* (response: HttpClientResponse.HttpClientResponse) {
    const body = decodeFailure(yield* Effect.orElseSucceed(response.json, () => null));
    if (Option.isSome(body)) return yield* new ChatMoveError(body.value);
    if (response.status === 404) {
      return yield* new ChatMoveError({
        reason: "version",
        message:
          "The other computer has an older version of Marion. Connect it again to update it.",
      });
    }
    if (response.status === 401 || response.status === 403) {
      return yield* new ChatMoveError({
        reason: "refused",
        message: "The other computer did not let this Mac in. Connect it again.",
      });
    }
    return yield* response.status === 500 || response.status === 400
      ? new ChatMoveError({ reason: "failed", message: "The other computer had a problem." })
      : lost();
  });

  const ask = <Name extends Action>(name: Name) => {
    const schemas = CHAT_MOVE_ACTIONS[name];
    const encode = Schema.encodeUnknownEffect(schemas.input as Schema.ConstraintEncoder<unknown>);
    return (input: (typeof CHAT_MOVE_ACTIONS)[Name]["input"]["Type"]) =>
      Effect.gen(function* () {
        const body = yield* encode(input).pipe(Effect.orDie);
        const response = yield* execute((baseUrl) =>
          HttpClientRequest.post(new URL(`${CHAT_MOVE_ROUTE}/${name}`, baseUrl)).pipe(
            HttpClientRequest.bodyJsonUnsafe(body),
          ),
        );
        if (response.status !== 200) return yield* reject(response);
        const decode = Schema.decodeUnknownEffect(
          Schema.Struct({ result: schemas.output }) as unknown as Schema.ConstraintDecoder<{
            readonly result: (typeof CHAT_MOVE_ACTIONS)[Name]["output"]["Type"];
          }>,
        );
        return (yield* response.json.pipe(Effect.flatMap(decode), Effect.mapError(lost))).result;
      });
  };

  const partUrl = (baseUrl: string, moveId: string, name: string) => {
    const url = new URL(`${CHAT_MOVE_ROUTE}/part`, baseUrl);
    url.searchParams.set("move", moveId);
    url.searchParams.set("name", name);
    return url;
  };

  return {
    check: ask("check"),
    prepare: ask("prepare"),
    seal: (input) => Effect.asVoid(ask("seal")(input)),
    finish: (input) => Effect.asVoid(ask("finish")(input)),
    release: (input) => Effect.asVoid(ask("release")(input)),
    describe: ask("describe"),
    begin: (input) => Effect.asVoid(ask("begin")(input)),
    commit: ask("commit"),
    status: ask("status"),
    cancel: ask("cancel"),
    readPart: (moveId, name) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const response = yield* execute((baseUrl) =>
            HttpClientRequest.get(partUrl(baseUrl, moveId, name)),
          );
          if (response.status !== 200) return yield* reject(response);
          return response.stream.pipe(Stream.mapError(lost));
        }),
      ),
    writePart: Effect.fnUntraced(function* (moveId, name, body) {
      const response = yield* execute((baseUrl) =>
        HttpClientRequest.put(partUrl(baseUrl, moveId, name)).pipe(
          HttpClientRequest.bodyStream(body, { contentType: "application/octet-stream" }),
        ),
      );
      if (response.status !== 200) return yield* reject(response);
    }),
  };
};
