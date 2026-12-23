import {
  bootstrapRemoteBearerSession,
  fetchRemoteSessionState,
} from "@marion-code/client-runtime/authorization";
import { fetchRemoteEnvironmentDescriptor } from "@marion-code/client-runtime/environment";
import { layerRemoteHttpClient } from "@marion-code/client-runtime/rpc";
import {
  AuthStandardClientScopes,
  ChatMovePreview,
  ChatMoveProgress,
  type ChatMoveRequest,
  DecidedMacStep,
  DesktopDiscoveredSshHostSchema,
  DesktopSshEnvironmentBootstrapSchema,
  DesktopSshEnvironmentTargetSchema,
  type DesktopBridge,
  type DesktopSshEnvironmentTarget,
  type MacStepDecision,
  type MacStepRef,
  type MessageId,
  type ThreadId,
  WaitingMessage,
} from "@marion-code/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { HttpClient } from "effect/http";

import { resolveInitialServerAuthGateState } from "../environments/primary/auth";
import { isMarionAgentEmbedded, isMarionAgentPhoneSurface } from "../lib/marionAgentHostBridge";
import { APP_VERSION } from "../branding";
import { clientPresentationMetadata } from "./clientMetadata";

export type SshBridge = Pick<
  DesktopBridge,
  | "discoverSshHosts"
  | "resolveSshHost"
  | "ensureSshEnvironment"
  | "releaseSshTunnelClaim"
  | "disconnectSshEnvironment"
  | "fetchSshEnvironmentDescriptor"
  | "bootstrapSshBearerSession"
  | "fetchSshSessionState"
  | "getConnectionCatalog"
  | "setConnectionCatalog"
> & {
  /** Carries a sign-in page's answer on `localhost:port` to that computer. */
  readonly carrySignInReturn?: (target: DesktopSshEnvironmentTarget, port: number) => Promise<void>;
  /** How far the Mac is with preparing that computer; null when it did not start. */
  readonly serverProgress?: (target: DesktopSshEnvironmentTarget) => Promise<ServerProgress | null>;
  /** Moves a chat between this Mac and the computers it reaches through SSH. */
  readonly chatMoves?: {
    readonly check: (request: ChatMoveRequest) => Promise<ChatMovePreview>;
    readonly start: (request: ChatMoveRequest) => Promise<ChatMoveProgress>;
    readonly status: (threadId: ThreadId) => Promise<ChatMoveProgress | null>;
    readonly cancel: (moveId: string) => Promise<ChatMoveProgress>;
    readonly openHere: (moveId: string) => Promise<ChatMoveProgress>;
    /** Moves that ended while no window was there to say so. */
    readonly ended: () => Promise<ReadonlyArray<ChatMoveProgress>>;
    readonly told: (moveId: string) => Promise<void>;
  };
  /** Keeps replies on this Mac for a computer that does not answer. */
  readonly waitingMessages?: {
    readonly list: () => Promise<ReadonlyArray<WaitingMessage>>;
    readonly save: (message: WaitingMessage) => Promise<void>;
    readonly remove: (messageId: MessageId) => Promise<void>;
  };
  /** Runs a step of a chat on another computer on this Mac, after the owner allowed it. */
  readonly macSteps?: {
    readonly list: () => Promise<ReadonlyArray<DecidedMacStep>>;
    readonly decide: (decision: MacStepDecision) => Promise<DecidedMacStep>;
    readonly stop: (step: MacStepRef) => Promise<void>;
    readonly reported: (step: MacStepRef) => Promise<void>;
  };
};

const ServerProgress = Schema.Struct({
  stage: Schema.Literals(["checking", "copying", "starting", "connecting", "connected", "failed"]),
  update: Schema.Literals(["ready", "busy", "newer", "failed"]),
  staysOn: Schema.Boolean,
});
export type ServerProgress = typeof ServerProgress.Type;

const SERVERS_ROUTE = "/api/marion-agent/servers";

/** A refusal that trying again cannot fix, such as a computer without a supported system. */
export class ServerProblemError extends Schema.TaggedError<ServerProblemError>()(
  "ServerProblemError",
  { message: Schema.String, problem: Schema.NullOr(Schema.String) },
) {}

const Answer = Schema.Struct({ result: Schema.Unknown });
const Refusal = Schema.Struct({ message: Schema.String, problem: Schema.NullOr(Schema.String) });
const decodeAnswer = Schema.decodeUnknownSync(Answer);
const isRefusal = Schema.is(Refusal);

async function askHost(action: string, input: unknown): Promise<unknown> {
  // Saved connections load before the page's own sign-in, which these routes require.
  await resolveInitialServerAuthGateState();
  const response = await fetch(`${SERVERS_ROUTE}/${action}`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) return decodeAnswer(body).result;
  if (isRefusal(body)) throw new ServerProblemError(body);
  throw new ServerProblemError({ message: `HTTP ${response.status}`, problem: null });
}

const layerHttp = layerRemoteHttpClient((input, init) => globalThis.fetch(input, init));
const runHttp = <A, E>(effect: Effect.Effect<A, E, HttpClient.HttpClient>) =>
  Effect.runPromise(effect.pipe(Effect.provide(layerHttp)));

const decodeHosts = Schema.decodeUnknownSync(Schema.Array(DesktopDiscoveredSshHostSchema));
const decodeTarget = Schema.decodeUnknownSync(DesktopSshEnvironmentTargetSchema);
const decodeBootstrap = Schema.decodeUnknownSync(DesktopSshEnvironmentBootstrapSchema);
const decodePreview = Schema.decodeUnknownSync(ChatMovePreview);
const decodeProgress = Schema.decodeUnknownSync(ChatMoveProgress);
const decodeEnded = Schema.decodeUnknownSync(Schema.Array(ChatMoveProgress));
const decodeLastProgress = Schema.decodeUnknownSync(Schema.NullOr(ChatMoveProgress));
const decodeServerProgress = Schema.decodeUnknownSync(Schema.NullOr(ServerProgress));
const decodeWaiting = Schema.decodeUnknownSync(Schema.Array(WaitingMessage));
const encodeWaiting = Schema.encodeSync(WaitingMessage);
const decodeMacStep = Schema.decodeUnknownSync(DecidedMacStep);
const decodeMacSteps = Schema.decodeUnknownSync(Schema.Array(DecidedMacStep));
const decodeCatalog = Schema.decodeUnknownSync(Schema.NullOr(Schema.String));

/** The Marion Code server on this Mac starts SSH for the window inside Marion Agent. */
const hostSshBridge: SshBridge = {
  discoverSshHosts: async () => decodeHosts(await askHost("discover", {})),
  resolveSshHost: async (alias) => decodeTarget(await askHost("resolve", { alias })),
  ensureSshEnvironment: async (target, options) =>
    decodeBootstrap(await askHost("ensure", { target, ...(options ? { options } : {}) })),
  releaseSshTunnelClaim: async (claim) => {
    await askHost("release", { claim });
  },
  disconnectSshEnvironment: async (target) => {
    await askHost("disconnect", { target });
  },
  carrySignInReturn: async (target, port) => {
    await askHost("sign-in-return", { target, port });
  },
  serverProgress: async (target) => decodeServerProgress(await askHost("progress", { target })),
  chatMoves: {
    check: async (request) => decodePreview(await askHost("move/check", request)),
    start: async (request) => decodeProgress(await askHost("move/start", request)),
    status: async (threadId) => decodeLastProgress(await askHost("move/status", { threadId })),
    cancel: async (moveId) => decodeProgress(await askHost("move/cancel", { moveId })),
    openHere: async (moveId) => decodeProgress(await askHost("move/open-here", { moveId })),
    ended: async () => decodeEnded(await askHost("move/ended", {})),
    told: async (moveId) => {
      await askHost("move/told", { moveId });
    },
  },
  waitingMessages: {
    list: async () => decodeWaiting(await askHost("waiting/list", {})),
    save: async (message) => {
      await askHost("waiting/save", { message: encodeWaiting(message) });
    },
    remove: async (messageId) => {
      await askHost("waiting/remove", { messageId });
    },
  },
  macSteps: {
    list: async () => decodeMacSteps(await askHost("step/list", {})),
    decide: async (decision) => decodeMacStep(await askHost("step/decide", decision)),
    stop: async ({ environmentId, turnItemId }) => {
      await askHost("step/stop", { environmentId, turnItemId });
    },
    reported: async ({ environmentId, turnItemId }) => {
      await askHost("step/reported", { environmentId, turnItemId });
    },
  },
  fetchSshEnvironmentDescriptor: (httpBaseUrl) =>
    runHttp(fetchRemoteEnvironmentDescriptor({ httpBaseUrl })),
  bootstrapSshBearerSession: (httpBaseUrl, credential) =>
    runHttp(
      bootstrapRemoteBearerSession({
        httpBaseUrl,
        credential,
        scopes: AuthStandardClientScopes,
        clientMetadata: clientPresentationMetadata({
          appVersion: APP_VERSION,
          hosted: false,
          identity: navigator,
          desktopBridge: undefined,
        }),
      }),
    ),
  fetchSshSessionState: (httpBaseUrl, bearerToken) =>
    runHttp(fetchRemoteSessionState({ httpBaseUrl, bearerToken })),
  getConnectionCatalog: async () => decodeCatalog(await askHost("catalog/read", {})),
  setConnectionCatalog: async (catalog, claim) => {
    await askHost("catalog/write", { catalog, ...(claim ? { claim } : {}) });
    return true;
  },
};

export function getSshBridge(): SshBridge | undefined {
  if (typeof window === "undefined") return undefined;
  if (window.desktopBridge !== undefined) return window.desktopBridge;
  return isMarionAgentEmbedded() &&
    !isMarionAgentPhoneSurface() &&
    window.location.hostname === "127.0.0.1"
    ? hostSshBridge
    : undefined;
}
