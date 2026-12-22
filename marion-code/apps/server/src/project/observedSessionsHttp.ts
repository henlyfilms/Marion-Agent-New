import { ThreadId } from "@marion-code/contracts";
import { recentOllamaModels } from "@marion-code/provider-ollama/server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { REUSABLE_DEV_SESSION_PREFIX } from "../auth/ReusableDevAuth.ts";
import { DESKTOP_ENTRY_LIMIT, DesktopHistoryEntry } from "./desktopSessionHistory.ts";
import * as ObservedAgentSessions from "./ObservedAgentSessions.ts";

export const OBSERVED_SESSIONS_ROUTE = "/api/marion-agent/observed-sessions";
export const DESKTOP_SESSIONS_ROUTE = "/api/marion-agent/desktop-sessions";
export const OPEN_DESKTOP_SESSION_ROUTE = `${DESKTOP_SESSIONS_ROUTE}/open` as const;
export const TAKE_OVER_SESSION_ROUTE = `${DESKTOP_SESSIONS_ROUTE}/take-over` as const;
export const LOCAL_MODELS_ROUTE = "/api/marion-agent/local-models";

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

const sessionFields = {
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
  title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
};

const SessionMessages = Schema.Array(ObservedSessionMessage).check(
  Schema.isMaxLength(ObservedAgentSessions.OBSERVED_HOST_MESSAGE_LIMIT),
);

const ObservedSessionRequest = Schema.Struct({
  ...sessionFields,
  messages: Schema.optionalKey(SessionMessages),
  state: ObservedAgentSessions.ObservedSessionState,
  turnStartedAt: Schema.optionalKey(IsoInstant),
});

const DesktopSessionRequest = Schema.Struct({
  ...sessionFields,
  threadId: Schema.String.check(Schema.isPattern(/^desktop-app:[A-Za-z0-9:_-]{1,240}$/)),
  appName: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(60)),
  messages: SessionMessages,
  earlier: Schema.Boolean,
  native: Schema.Boolean,
  messageId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)),
  ),
});

const OpenDesktopSessionRequest = Schema.Struct({
  ...sessionFields,
  threadId: Schema.String.check(Schema.isPattern(/^desktop-session:[A-Za-z0-9:_-]{1,240}$/)),
  appName: DesktopSessionRequest.fields.appName,
  origin: Schema.Literals(["desktop", "terminal"]),
  entries: Schema.Array(DesktopHistoryEntry).check(Schema.isMaxLength(DESKTOP_ENTRY_LIMIT)),
  earlier: Schema.Boolean,
  messageId: DesktopSessionRequest.fields.messageId,
  follow: Schema.optionalKey(Schema.Boolean),
});

const TakeOverRequest = Schema.Struct({
  threadId: Schema.String.check(
    Schema.isPattern(/^(?:desktop-session|import):[A-Za-z0-9:_-]{1,240}$/),
  ),
});

const decodeRequest = Schema.decodeUnknownOption(ObservedSessionRequest);
const decodeDesktopRequest = Schema.decodeUnknownOption(DesktopSessionRequest);
const decodeOpenRequest = Schema.decodeUnknownOption(OpenDesktopSessionRequest);
const decodeTakeOverRequest = Schema.decodeUnknownOption(TakeOverRequest);

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

const refuseCaller = Effect.fn("ObservedSessionsHttp.refuseCaller")(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
  if (Option.isNone(session)) return refusal(401, "unauthorized");
  return session.value.sessionId.startsWith(REUSABLE_DEV_SESSION_PREFIX)
    ? null
    : refusal(403, "host_only");
});

const isInstant = (value: string) => !Number.isNaN(Date.parse(value));

const validPlaces = (
  path: Path.Path,
  body: {
    readonly cwd: string;
    readonly projectRoot?: string;
    readonly messages?: ReadonlyArray<{ readonly createdAt: string }>;
  },
) =>
  path.isAbsolute(body.cwd) &&
  (body.projectRoot === undefined || path.isAbsolute(body.projectRoot)) &&
  (body.messages ?? []).every((message) => isInstant(message.createdAt));

const failedAnswer = (
  provider: string,
  error:
    | ObservedAgentSessions.ObservedSessionWriteError
    | ObservedAgentSessions.ObservedSessionProjectError,
) =>
  Effect.logWarning("Could not save a Marion Agent session", { provider, error: error._tag }).pipe(
    Effect.as(
      error._tag === "ObservedSessionProjectError"
        ? refusal(422, "project_invalid")
        : refusal(500, "write_failed"),
    ),
  );

const observedLayer = HttpRouter.add(
  "POST",
  OBSERVED_SESSIONS_ROUTE,
  Effect.gen(function* () {
    const refused = yield* refuseCaller();
    if (refused !== null) return refused;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = decodeRequest(yield* Effect.orElseSucceed(request.json, () => undefined));
    const path = yield* Path.Path;
    if (
      Option.isNone(body) ||
      !validPlaces(path, body.value) ||
      (body.value.turnStartedAt !== undefined && !isInstant(body.value.turnStartedAt))
    ) {
      return refusal(400, "invalid_request");
    }
    const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
    const { provider, projectRoot, ...session } = body.value;
    return yield* observed
      .observe({
        ...session,
        source: provider,
        cwd: path.resolve(session.cwd),
        projectRoot: projectRoot === undefined ? undefined : path.resolve(projectRoot),
      })
      .pipe(
        Effect.map((result) => HttpServerResponse.jsonUnsafe(result, { headers: NO_STORE })),
        Effect.catch((error) => failedAnswer(provider, error)),
      );
  }),
);

const desktopLayer = HttpRouter.add(
  "POST",
  DESKTOP_SESSIONS_ROUTE,
  Effect.gen(function* () {
    const refused = yield* refuseCaller();
    if (refused !== null) return refused;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = decodeDesktopRequest(yield* Effect.orElseSucceed(request.json, () => undefined));
    const path = yield* Path.Path;
    if (Option.isNone(body) || !validPlaces(path, body.value)) {
      return refusal(400, "invalid_request");
    }
    const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
    const { provider, projectRoot, threadId, ...session } = body.value;
    return yield* observed
      .continueDesktop({
        ...session,
        threadId: ThreadId.make(threadId),
        source: provider,
        cwd: path.resolve(session.cwd),
        projectRoot: projectRoot === undefined ? undefined : path.resolve(projectRoot),
      })
      .pipe(
        Effect.map((result) => HttpServerResponse.jsonUnsafe(result, { headers: NO_STORE })),
        Effect.catch((error) => failedAnswer(provider, error)),
      );
  }),
);

const openDesktopLayer = HttpRouter.add(
  "POST",
  OPEN_DESKTOP_SESSION_ROUTE,
  Effect.gen(function* () {
    const refused = yield* refuseCaller();
    if (refused !== null) return refused;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = decodeOpenRequest(yield* Effect.orElseSucceed(request.json, () => undefined));
    const path = yield* Path.Path;
    if (
      Option.isNone(body) ||
      !validPlaces(path, { ...body.value, messages: body.value.entries })
    ) {
      return refusal(400, "invalid_request");
    }
    const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
    const { provider, projectRoot, threadId, ...session } = body.value;
    return yield* observed
      .openDesktop({
        ...session,
        threadId: ThreadId.make(threadId),
        source: provider,
        cwd: path.resolve(session.cwd),
        projectRoot: projectRoot === undefined ? undefined : path.resolve(projectRoot),
      })
      .pipe(
        Effect.map((result) => HttpServerResponse.jsonUnsafe(result, { headers: NO_STORE })),
        Effect.catch((error) => failedAnswer(provider, error)),
      );
  }),
);

const takeOverLayer = HttpRouter.add(
  "POST",
  TAKE_OVER_SESSION_ROUTE,
  Effect.gen(function* () {
    const refused = yield* refuseCaller();
    if (refused !== null) return refused;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = decodeTakeOverRequest(yield* Effect.orElseSucceed(request.json, () => undefined));
    if (Option.isNone(body)) return refusal(400, "invalid_request");
    const observed = yield* ObservedAgentSessions.ObservedAgentSessions;
    return yield* observed.takeOverDesktop(ThreadId.make(body.value.threadId)).pipe(
      Effect.map((hold) => HttpServerResponse.jsonUnsafe({ hold }, { headers: NO_STORE })),
      Effect.catch((error) => failedAnswer("desktop", error)),
    );
  }),
);

const localModelsLayer = HttpRouter.add(
  "GET",
  LOCAL_MODELS_ROUTE,
  Effect.gen(function* () {
    const refused = yield* refuseCaller();
    if (refused !== null) return refused;
    const models = yield* recentOllamaModels;
    return HttpServerResponse.jsonUnsafe({ models }, { headers: NO_STORE });
  }),
);

export const layer = Layer.mergeAll(
  observedLayer,
  desktopLayer,
  openDesktopLayer,
  takeOverLayer,
  localModelsLayer,
);
