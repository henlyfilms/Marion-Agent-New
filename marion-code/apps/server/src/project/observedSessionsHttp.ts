import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { REUSABLE_DEV_SESSION_PREFIX } from "../auth/ReusableDevAuth.ts";
import * as ObservedAgentSessions from "./ObservedAgentSessions.ts";

export const OBSERVED_SESSIONS_ROUTE = "/api/marion-agent/observed-sessions";

const NO_STORE = { "cache-control": "no-store" };

const FolderPath = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096));

const IsoInstant = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/),
);

const ObservedSessionMessage = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String.check(Schema.isMaxLength(ObservedAgentSessions.OBSERVED_HOST_TEXT_LIMIT)),
  createdAt: IsoInstant,
});

const ObservedSessionRequest = Schema.Struct({
  provider: ObservedAgentSessions.ObservedSessionProvider,
  providerSessionId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/)),
  cwd: FolderPath,
  projectRoot: Schema.optionalKey(FolderPath),
  model: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  modelOptions: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,64}$/)),
        value: Schema.String.check(Schema.isMaxLength(64)),
      }),
    ).check(Schema.isMaxLength(8)),
  ),
  messages: Schema.optionalKey(
    Schema.Array(ObservedSessionMessage).check(
      Schema.isMaxLength(ObservedAgentSessions.OBSERVED_HOST_MESSAGE_LIMIT),
    ),
  ),
  title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  state: ObservedAgentSessions.ObservedSessionState,
  turnStartedAt: Schema.optionalKey(IsoInstant),
});

const decodeRequest = Schema.decodeUnknownOption(ObservedSessionRequest);

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

export const layer = HttpRouter.add(
  "POST",
  OBSERVED_SESSIONS_ROUTE,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
    if (Option.isNone(session)) return refusal(401, "unauthorized");
    if (!session.value.sessionId.startsWith(REUSABLE_DEV_SESSION_PREFIX)) {
      return refusal(403, "host_only");
    }
    const body = decodeRequest(yield* Effect.orElseSucceed(request.json, () => undefined));
    const path = yield* Path.Path;
    if (
      Option.isNone(body) ||
      !path.isAbsolute(body.value.cwd) ||
      (body.value.projectRoot !== undefined && !path.isAbsolute(body.value.projectRoot)) ||
      body.value.messages?.some((message) => Number.isNaN(Date.parse(message.createdAt))) ===
        true ||
      (body.value.turnStartedAt !== undefined && Number.isNaN(Date.parse(body.value.turnStartedAt)))
    ) {
      return refusal(400, "invalid_request");
    }
    const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
    const result = yield* observed
      .observe({
        source: body.value.provider,
        providerSessionId: body.value.providerSessionId,
        cwd: path.resolve(body.value.cwd),
        projectRoot:
          body.value.projectRoot === undefined ? undefined : path.resolve(body.value.projectRoot),
        model: body.value.model,
        modelOptions: body.value.modelOptions,
        messages: body.value.messages,
        title: body.value.title,
        state: body.value.state,
        turnStartedAt: body.value.turnStartedAt,
      })
      .pipe(Effect.result);
    if (result._tag === "Failure") {
      yield* Effect.logWarning("Could not observe a Marion Agent session", {
        provider: body.value.provider,
        error: result.failure._tag,
      });
      return refusal(
        result.failure._tag === "ObservedSessionProjectError" ? 422 : 500,
        result.failure._tag === "ObservedSessionProjectError" ? "project_invalid" : "write_failed",
      );
    }
    return HttpServerResponse.jsonUnsafe(result.success, { headers: NO_STORE });
  }),
);
