import {
  DesktopSshEnvironmentEnsureInputSchema,
  DesktopSshEnvironmentTargetSchema,
} from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { PHONE_CLIENT_HEADER } from "../auth/PhoneWorkspaceGuard.ts";
import { REUSABLE_DEV_SESSION_PREFIX } from "../auth/ReusableDevAuth.ts";
import * as MarionServers from "./MarionServers.ts";

export const MARION_SERVERS_ROUTE = "/api/marion-agent/servers";

const NO_STORE = { "cache-control": "no-store" };
const CATALOG_LIMIT = 4 * 1024 * 1024;

const TargetInput = Schema.Struct({ target: DesktopSshEnvironmentTargetSchema });
const SignInReturnInput = Schema.Struct({
  target: DesktopSshEnvironmentTargetSchema,
  port: Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65_535 })),
});
const AliasInput = Schema.Struct({
  alias: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
});
const ClaimInput = Schema.Struct({
  claim: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
});
const CatalogInput = Schema.Struct({
  catalog: Schema.String.check(Schema.isMaxLength(CATALOG_LIMIT)),
  claim: Schema.optionalKey(ClaimInput.fields.claim),
});

const answer = (body: unknown, status = 200) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: NO_STORE });

/**
 * These routes start SSH with the owner's keys, so only the window inside Marion Agent may call
 * them: never a paired phone, another website or a linked server.
 */
export const isHostWindow = (input: {
  readonly origin: string | undefined;
  readonly host: string | undefined;
  readonly sessionId: string | null;
  readonly phone: string | undefined;
}) =>
  input.phone === undefined &&
  input.sessionId?.startsWith(REUSABLE_DEV_SESSION_PREFIX) === true &&
  (input.origin === undefined || input.origin === `http://${input.host}`);

export const refuseCaller = Effect.fn("MarionServersHttp.refuseCaller")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (Option.isNone(session)) return answer({ message: "Sign in first.", problem: null }, 401);
  return isHostWindow({
    origin: request.headers.origin,
    host: request.headers.host,
    sessionId: session.value.sessionId,
    phone: request.headers[PHONE_CLIENT_HEADER],
  })
    ? null
    : answer({ message: "Only Marion Agent on this Mac can do this.", problem: "host" }, 403);
});

const route = <S extends Schema.ConstraintDecoder<unknown>, A>(
  action: string,
  input: S,
  handle: (value: S["Type"]) => Effect.Effect<A, MarionServers.MarionServersError>,
) => {
  const decode = Schema.decodeUnknownOption(input);
  return HttpRouter.add(
    "POST",
    `${MARION_SERVERS_ROUTE}/${action}`,
    Effect.gen(function* () {
      const refused = yield* refuseCaller();
      if (refused !== null) return refused;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const body = decode(yield* Effect.orElseSucceed(request.json, () => undefined));
      if (Option.isNone(body))
        return answer({ message: "The request is not valid.", problem: null }, 400);
      return yield* handle(body.value).pipe(
        Effect.map((result) => answer({ result: result ?? null })),
        Effect.catch((error) =>
          Effect.succeed(answer({ message: error.message, problem: error.problem }, 502)),
        ),
      );
    }),
  );
};

export const layer = Layer.unwrap(
  Effect.map(MarionServers.MarionServers, (servers) =>
    Layer.mergeAll(
      route("discover", Schema.Struct({}), () => servers.discover),
      route("resolve", AliasInput, ({ alias }) => servers.resolve(alias)),
      route("ensure", DesktopSshEnvironmentEnsureInputSchema, ({ target, options }) =>
        servers.ensure(target, options),
      ),
      route("release", ClaimInput, ({ claim }) => servers.release(claim)),
      route("disconnect", TargetInput, ({ target }) => servers.disconnect(target)),
      route("sign-in-return", SignInReturnInput, ({ target, port }) =>
        servers.signInReturn(target, port),
      ),
      route("progress", TargetInput, ({ target }) => servers.progress(target)),
      route("catalog/read", Schema.Struct({}), () => servers.readCatalog),
      route("catalog/write", CatalogInput, ({ catalog, claim }) =>
        servers.writeCatalog(catalog, claim),
      ),
    ),
  ),
).pipe(Layer.provide(MarionServers.layer));
