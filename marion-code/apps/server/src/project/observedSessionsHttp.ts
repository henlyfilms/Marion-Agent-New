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

const ObservedSessionRequest = Schema.Struct({
  provider: Schema.Literals(["claudeAgent", "codex"]),
  providerSessionId: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/)),
  cwd: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4096)),
  title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  state: ObservedAgentSessions.ObservedSessionState,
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
    if (Option.isNone(body) || !path.isAbsolute(body.value.cwd)) {
      return refusal(400, "invalid_request");
    }
    const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
    const result = yield* observed
      .observe({
        source: body.value.provider,
        providerSessionId: body.value.providerSessionId,
        cwd: path.resolve(body.value.cwd),
        title: body.value.title,
        state: body.value.state,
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
