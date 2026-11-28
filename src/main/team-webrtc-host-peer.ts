import { createHash, randomBytes, verify } from "node:crypto";
import { openAsBlob } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { isDynamicRecord, isString } from "@openbot/contracts/runtime-values";
import { TEAM_API_ROUTES } from "@openbot/contracts/team-api-routes";
import { browserViewStreamSessionId } from "@openbot/contracts/team-protocol/browser-view-v1";
import { TEAM_PROTOCOL_CAPABILITY_LIMITS } from "@openbot/contracts/team-protocol/capability-limits";
import {
  encodeTeamCapabilitiesV10,
  expandTeamCapabilitiesV10,
  TEAM_CURRENT_CAPABILITIES,
} from "@openbot/contracts/team-protocol/current";
import { isSyncClientMessage } from "@openbot/contracts/team-protocol/sync-v1";
import { encodeTeamProtocolV1ClientEvent } from "@openbot/contracts/team-protocol/v1";
import {
  decodeTeamProtocolV2AuthFrame,
  decodeTeamProtocolV2EventFrame,
  decodeTeamProtocolV2RpcFrame,
  encodeTeamProtocolV2Frame,
  type TeamProtocolV2AuthFrame,
  type TeamProtocolV2Json,
  type TeamProtocolV2RpcFrame,
  teamProtocolV2AuthenticationTranscript,
} from "@openbot/contracts/team-protocol/v2";
import { TEAM_PI_MUSE_CAPABILITY } from "@openbot/contracts/team-protocol/v7";
import { TEAM_OPEN_PROVIDERS_CAPABILITY } from "@openbot/contracts/team-protocol/v8";
import { TEAM_LONG_CAPABILITY_LISTS_CAPABILITY } from "@openbot/contracts/team-protocol/v9";
import {
  readTeamCapabilitiesV10,
  TEAM_ABSENT_CAPABILITIES_HEADER,
  TEAM_CAPABILITY_BASELINE_CAPABILITY,
  TEAM_PROTOCOL_V10,
  TEAM_PROTOCOL_V10_ABSENT_LIMIT,
} from "@openbot/contracts/team-protocol/v10";
import { WORKFLOW_SPOT_CONTROL } from "@openbot/contracts/team-protocol/workflow-presence-v1";
import { sourceText } from "@openbot/i18n/source";
import { createOpenBotLogger } from "@openbot/logging";
import { Cause, Context, Deferred, Effect, Exit, Fiber, Layer, ManagedRuntime } from "effect";
import type * as Ws from "ws";
import { reportOriginalFailure } from "../backend/effect-boundary";
import type { VerifiedRemoteSessionTicket } from "./central-auth-manager";
import { contentDispositionFileName } from "./content-disposition";
import {
  decodeRemoteDesktopSignalBinary,
  decodeRemoteDesktopSignalControl,
  encodeRemoteDesktopSignalBinary,
  encodeRemoteDesktopSignalControl,
} from "./remote-desktop-signal";
import { RemoteWorkflowError, remoteCall, remoteDecode } from "./remote-service-effects";
import {
  forwardedEventFrame,
  forwardedPeerProtocol,
  forwardedRequestBody,
  forwardedResponseBody,
} from "./team-forwarded-codec";
import type { TeamStore } from "./team-store";
import type { TeamWebRtcBridge } from "./team-webrtc-bridge";
import { type ReceivedWebRtcFile, TeamFileTooLargeError, TeamWebRtcFileTransfer } from "./team-webrtc-file-transfer";
import { rawDataBytes, sendableCloseCode } from "./ws-raw-data";

const requireModule = createRequire(import.meta.url);
const webSockets: typeof Ws = requireModule(join(dirname(requireModule.resolve("ws/package.json")), "index.js"));
const logger = createOpenBotLogger("team-webrtc-host-peer");
const MAXIMUM_BUFFERED_EVENTS = 2_000;
const MAXIMUM_PENDING_SYNC_CONTROLS = 256;
const MAXIMUM_BUFFERED_EVENT_CHARACTERS = 32 * 1024 * 1024;
const MAXIMUM_KEPT_RESPONSES = 1_000;
const MAXIMUM_KEPT_RESPONSE_CHARACTERS = 4 * 1024 * 1024;
const MAXIMUM_DESKTOP_STREAMS = 6;

export interface TeamWebRtcHostPeerOptions {
  bridge: TeamWebRtcBridge;
  store: TeamStore;
  appVersion: string;
  transferDirectory: string;
  closeSession?: (sessionId: string) => Effect.Effect<void, RemoteWorkflowError>;
  pathChanged?: (sessionId: string, lost: boolean) => void;
  memberConnected?: (membershipId: string, role: IncomingConnection["role"]) => void;
  peerMemberChanged?: (peerId: string, membershipId: string | null) => void;
  verifyClientTicket?:
    | ((ticket: string) => Effect.Effect<VerifiedRemoteSessionTicket, RemoteWorkflowError>)
    | undefined;
}

export interface IncomingConnection {
  hostId: string;
  connectionId: string;
  sessionId: string;
  userId: string;
  membershipId: string;
  role: "owner" | "admin" | "member";
  sessionExpiresAt: number;
}

class HostPeerTransport extends Context.Service<
  HostPeerTransport,
  {
    send(...args: Parameters<TeamWebRtcBridge["send"]>): Effect.Effect<void, RemoteWorkflowError>;
    fetch(input: URL, init: RequestInit): Effect.Effect<Response, RemoteWorkflowError>;
  }
>()("openbot/main/HostPeerTransport") {}

export class TeamWebRtcHostPeer {
  readonly #bridge: TeamWebRtcBridge;
  readonly #runtime: ManagedRuntime.ManagedRuntime<HostPeerTransport, never>;
  readonly #operations = new Set<Fiber.Fiber<void, RemoteWorkflowError>>();
  readonly #closingSessions = new Set<Fiber.Fiber<void>>();
  #disposal: Fiber.Fiber<void> | null = null;
  readonly #store: TeamStore;
  readonly #appVersion: string;
  readonly #files: TeamWebRtcFileTransfer;
  readonly #closeSession: (sessionId: string) => Effect.Effect<void, RemoteWorkflowError>;
  readonly #pathChanged: (sessionId: string, lost: boolean) => void;
  readonly #memberConnected: (membershipId: string, role: IncomingConnection["role"]) => void;
  readonly #peerMemberChanged: (peerId: string, membershipId: string | null) => void;
  #sessionMembershipId: string | null = null;
  readonly #verifyClientTicket:
    | ((ticket: string) => Effect.Effect<VerifiedRemoteSessionTicket, RemoteWorkflowError>)
    | null;
  readonly #responses = new Map<string, string>();
  #responseCharacters = 0;
  readonly #responsesInFlight = new Map<string, Fiber.Fiber<string, RemoteWorkflowError>>();
  readonly #events = new Map<number, string>();
  #eventCharacters = 0;
  #peerCapabilities = new Set<string>();
  #peerId: string | null = null;
  readonly #hostId: string;
  #localApiPort: number | null = null;
  #localSessionToken: string | null = null;
  #localSessionId: string | null = null;
  #eventsSocket: Ws.WebSocket | null = null;
  #eventsReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #eventsReconnectAttempts = 0;
  #nextEventSequence = 1;
  #eventsSentThrough = 0;
  #eventResetPending = false;
  #pendingSyncControls: string[] = [];
  #eventSender: string | null = null;
  readonly #desktopSockets = new Map<string, Ws.WebSocket>();
  #sessionExpirationTimer: ReturnType<typeof setTimeout> | null = null;
  #sessionPreparation: Deferred.Deferred<void, RemoteWorkflowError> | null = null;
  #pendingConnection: IncomingConnection | null = null;
  #peerBinding: { localFingerprint: string; remoteFingerprint: string } | null = null;
  #sessionBinding: { localFingerprint: string; remoteFingerprint: string } | null = null;
  #authenticationCompletion: {
    claims: VerifiedRemoteSessionTicket;
    clientNonce: string;
    hostNonce: string;
  } | null = null;

  constructor(options: TeamWebRtcHostPeerOptions, input: { peerId: string; hostId: string; localApiPort: number }) {
    this.#peerId = input.peerId;
    this.#hostId = input.hostId;
    this.#localApiPort = input.localApiPort;
    this.#bridge = options.bridge;
    this.#runtime = ManagedRuntime.make(
      Layer.succeed(
        HostPeerTransport,
        HostPeerTransport.of({
          send: (...args) => options.bridge.send(...args),
          fetch: (input, init) =>
            Effect.tryPromise({
              try: (signal) => fetch(input, { ...init, signal }),
              catch: (cause) => new RemoteWorkflowError({ cause }),
            }),
        }),
      ),
    );
    this.#store = options.store;
    this.#appVersion = options.appVersion;
    this.#files = new TeamWebRtcFileTransfer(
      options.bridge,
      join(options.transferDirectory, createHash("sha256").update(input.peerId).digest("hex")),
      undefined,
      (peerId) => peerId === this.#peerId && this.#localSessionToken !== null,
    );
    this.#closeSession = options.closeSession ?? (() => Effect.void);
    this.#pathChanged = options.pathChanged ?? (() => undefined);
    this.#memberConnected = options.memberConnected ?? (() => undefined);
    this.#peerMemberChanged = options.peerMemberChanged ?? (() => undefined);
    this.#verifyClientTicket = options.verifyClientTicket ?? null;
    this.#bridge.on("connected", this.#onConnected);
    this.#bridge.on("data", this.#onData);
    this.#bridge.on("disconnected", this.#onDisconnected);
    this.#bridge.on("pathLost", this.#onPathLost);
    this.#bridge.on("pathRestored", this.#onPathRestored);
  }

  readonly revokeSession = Effect.fn("TeamHostPeer.revokeSession")(function* (
    this: TeamWebRtcHostPeer,
    sessionId: string,
  ) {
    if (sessionId !== this.#localSessionId && sessionId !== this.#pendingConnection?.sessionId) return;
    const peerId = this.#peerId;
    yield* this.#beginDisposal();
    if (peerId) yield* this.#bridge.disconnectPeer(peerId).pipe(Effect.catch(() => Effect.void));
  }).bind(this);

  #setPeerAuthenticated(peerId: string, authenticated: boolean): void {
    this.#files.setPeerAuthenticated(peerId, authenticated);
    this.#peerMemberChanged(peerId, authenticated ? this.#sessionMembershipId : null);
  }

  hasActiveTransfers(): boolean {
    return this.#files.hasActiveTransfers();
  }

  #dispatch(operation: Effect.Effect<void, RemoteWorkflowError, HostPeerTransport>): void {
    const fiber = this.#runtime.runFork(operation);
    this.#operations.add(fiber);
    fiber.addObserver(() => this.#operations.delete(fiber));
  }

  readonly dispose = Effect.fn("TeamHostPeer.dispose")(function* (this: TeamWebRtcHostPeer) {
    const fiber = yield* this.#beginDisposal();
    yield* Fiber.join(fiber);
  }, Effect.uninterruptible).bind(this);

  readonly #beginDisposal = Effect.fn("TeamHostPeer.beginDisposal")(function* (this: TeamWebRtcHostPeer) {
    if (this.#disposal) return this.#disposal;
    this.#bridge.off("connected", this.#onConnected);
    this.#bridge.off("data", this.#onData);
    this.#bridge.off("disconnected", this.#onDisconnected);
    this.#bridge.off("pathLost", this.#onPathLost);
    this.#bridge.off("pathRestored", this.#onPathRestored);
    yield* this.#closeLocalSession(false);
    this.#forgetResponses();
    this.#peerId = null;
    this.#pendingConnection = null;
    this.#peerBinding = null;
    const disposal = yield* Effect.forkDetach(
      Effect.gen({ self: this }, function* () {
        yield* this.#files.stop().pipe(Effect.catch(() => Effect.void));
        yield* Fiber.awaitAll([...this.#operations, ...this.#closingSessions]);
        yield* this.#runtime.disposeEffect;
      }),
      { startImmediately: false },
    );
    this.#disposal = disposal;
    return disposal;
  }, Effect.uninterruptible);

  readonly incoming = Effect.fn("TeamHostPeer.incoming")(function* (
    this: TeamWebRtcHostPeer,
    connection: IncomingConnection,
  ) {
    if (!this.#peerId || connection.hostId !== this.#hostId) return;
    if (connection.sessionId === this.#localSessionId && this.#localSessionToken) {
      this.#pendingConnection = connection;
      return;
    }
    yield* this.#closeLocalSession();
    this.#pendingConnection = connection;
  }).bind(this);

  readonly #onConnected = (peerId: string, binding?: { localFingerprint: string; remoteFingerprint: string }): void => {
    if (peerId !== this.#peerId) return;
    this.#peerBinding = binding ?? null;
    if (
      !this.#pendingConnection ||
      this.#pendingConnection.sessionId !== this.#localSessionId ||
      !this.#localSessionToken
    )
      return;
    if (
      this.#sessionBinding &&
      binding &&
      this.#sessionBinding.localFingerprint === binding.localFingerprint &&
      this.#sessionBinding.remoteFingerprint === binding.remoteFingerprint
    ) {
      this.#pendingConnection = null;
      this.#setPeerAuthenticated(peerId, true);
      return;
    }
    this.#dispatch(this.#closeLocalSession(false));
  };

  readonly #openIncomingSession = Effect.fn("TeamHostPeer.openIncomingSession")(function* (
    this: TeamWebRtcHostPeer,
    peerId: string,
    connection: Omit<IncomingConnection, "connectionId">,
  ): Effect.fn.Return<void, RemoteWorkflowError, HostPeerTransport> {
    if (peerId !== this.#peerId) return;
    if (connection.sessionId === this.#localSessionId && this.#localSessionToken) return;
    this.#events.clear();
    this.#eventCharacters = 0;
    this.#forgetResponses();
    this.#nextEventSequence = 1;
    this.#eventsSentThrough = 0;
    this.#eventResetPending = false;
    this.#pendingSyncControls = [];
    const expiresAt = connection.sessionExpiresAt * 1_000;
    if (expiresAt <= Date.now()) return;
    const session = yield* remoteDecode(() => this.#store.openRemoteSession({ ...connection, expiresAt }));
    this.#localSessionToken = session.sessionToken;
    this.#localSessionId = connection.sessionId;
    this.#sessionMembershipId = connection.membershipId;
    this.#scheduleSessionExpiration(expiresAt);
    this.#memberConnected(connection.membershipId, connection.role);
  });

  #scheduleSessionExpiration(expiresAt: number): void {
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      this.#dispatch(this.#closeLocalSession());
      return;
    }
    this.#sessionExpirationTimer = setTimeout(
      () => this.#scheduleSessionExpiration(expiresAt),
      Math.min(remaining, 2_147_483_647),
    );
    this.#sessionExpirationTimer.unref?.();
  }

  readonly #onData = (
    peerId: string,
    channel: "rpc" | "events" | "files" | "desktop",
    data: string | ArrayBuffer,
  ): void => {
    if (peerId !== this.#peerId) return;
    const authFrame = channel === "rpc" && isString(data) ? authenticationFrame(data) : null;
    if (authFrame?.type === "auth-init") {
      this.#dispatch(
        this.#handleAuthentication(peerId, authFrame).pipe(
          Effect.catchCause((cause) => this.#rejectAuthentication(peerId, authFrame.type, cause)),
        ),
      );
      return;
    }
    if (authFrame?.type === "auth-complete") {
      this.#dispatch(
        this.#completeAuthentication(peerId, authFrame).pipe(
          Effect.catchCause((cause) => this.#rejectAuthentication(peerId, authFrame.type, cause)),
        ),
      );
      return;
    }
    if (!this.#localSessionToken) {
      this.#dispatch(this.#failProtocol(peerId));
      return;
    }
    if (channel === "desktop") {
      this.#dispatch(
        this.#handleDesktopSignal(data).pipe(Effect.catchCause(() => Effect.sync(() => this.#closeDesktopSockets()))),
      );
      return;
    }
    if (!isString(data)) {
      if (channel === "rpc" || channel === "events") this.#dispatch(this.#failProtocol(peerId));
      return;
    }
    if (channel === "rpc")
      this.#dispatch(this.#handleRpc(data).pipe(Effect.catchCause(() => this.#failProtocol(peerId))));
    else if (channel === "events")
      this.#dispatch(this.#handleEventControl(data).pipe(Effect.catchCause(() => this.#failProtocol(peerId))));
  };

  readonly #onDisconnected = (peerId: string): void => {
    if (peerId === this.#peerId) {
      this.#setPeerAuthenticated(peerId, false);
      this.#sessionPreparation = null;
      this.#pendingConnection = null;
      this.#peerBinding = null;
      this.#peerCapabilities.clear();
      this.#authenticationCompletion = null;
      this.#dispatch(this.#closeLocalSession(false));
    }
  };

  readonly #onPathLost = (peerId: string): void => {
    if (peerId === this.#peerId && this.#localSessionId) this.#pathChanged(this.#localSessionId, true);
  };

  readonly #onPathRestored = (peerId: string): void => {
    if (peerId === this.#peerId && this.#localSessionId) this.#pathChanged(this.#localSessionId, false);
  };

  readonly #handleAuthentication = Effect.fn("TeamHostPeer.handleAuthentication")(function* (
    this: TeamWebRtcHostPeer,
    peerId: string,
    frame: Extract<TeamProtocolV2AuthFrame, { type: "auth-init" }>,
  ): Effect.fn.Return<void, RemoteWorkflowError, HostPeerTransport> {
    const pending = this.#pendingConnection;
    const binding = this.#peerBinding;
    const verifyClientTicket = this.#verifyClientTicket;
    if (!pending || !binding || !verifyClientTicket || this.#authenticationCompletion || this.#sessionPreparation) {
      return yield* new RemoteWorkflowError({ cause: new Error("Remote authentication is not ready.") });
    }
    const claims = yield* verifyClientTicket(frame.ticket);
    if (this.#peerId !== peerId || this.#pendingConnection !== pending || this.#peerBinding !== binding) {
      return yield* new RemoteWorkflowError({ cause: new Error("Remote authentication was cancelled.") });
    }
    if (
      claims.hostId !== this.#hostId ||
      claims.sessionId !== pending.sessionId ||
      claims.userId !== pending.userId ||
      claims.membershipId !== pending.membershipId ||
      claims.role !== pending.role ||
      claims.clientPublicKey !== frame.clientPublicKey ||
      claims.sessionExpiresAt !== pending.sessionExpiresAt
    ) {
      return yield* new RemoteWorkflowError({
        cause: new Error("The client ticket does not match the Signal connection."),
      });
    }
    const transcript = teamProtocolV2AuthenticationTranscript({
      hostId: this.#hostId,
      sessionId: claims.sessionId,
      ticket: frame.ticket,
      clientPublicKey: frame.clientPublicKey,
      clientNonce: frame.clientNonce,
      clientFingerprint: binding.remoteFingerprint,
      hostFingerprint: binding.localFingerprint,
    });
    if (
      !(yield* remoteDecode(() =>
        verify(null, Buffer.from(transcript), frame.clientPublicKey, Buffer.from(frame.signature, "base64url")),
      ))
    ) {
      return yield* new RemoteWorkflowError({ cause: new Error("The client proof of possession is invalid.") });
    }
    const hostNonce = randomBytes(32).toString("base64url");
    const responseTranscript = teamProtocolV2AuthenticationTranscript({
      hostId: this.#hostId,
      sessionId: claims.sessionId,
      ticket: frame.ticket,
      clientPublicKey: frame.clientPublicKey,
      clientNonce: frame.clientNonce,
      hostNonce,
      clientFingerprint: binding.remoteFingerprint,
      hostFingerprint: binding.localFingerprint,
    });
    this.#authenticationCompletion = { claims, clientNonce: frame.clientNonce, hostNonce };
    yield* HostPeerTransport.use((transport) =>
      transport.send(
        peerId,
        "rpc",
        encodeTeamProtocolV2Frame({
          version: 2,
          type: "auth-ready",
          clientNonce: frame.clientNonce,
          hostNonce,
          signature: this.#store.signRemoteAuthentication(responseTranscript),
        }),
      ),
    );
  });

  readonly #completeAuthentication = Effect.fn("TeamHostPeer.completeAuthentication")(function* (
    this: TeamWebRtcHostPeer,
    peerId: string,
    frame: Extract<TeamProtocolV2AuthFrame, { type: "auth-complete" }>,
  ): Effect.fn.Return<void, RemoteWorkflowError, HostPeerTransport> {
    const completion = this.#authenticationCompletion;
    if (
      !completion ||
      frame.clientNonce !== completion.clientNonce ||
      frame.hostNonce !== completion.hostNonce ||
      this.#sessionPreparation
    ) {
      return yield* new RemoteWorkflowError({ cause: new Error("The authentication completion is invalid.") });
    }
    this.#authenticationCompletion = null;
    const preparation = Deferred.makeUnsafe<void, RemoteWorkflowError>();
    this.#sessionPreparation = preparation;
    yield* this.#openIncomingSession(peerId, completion.claims).pipe(
      Effect.onExit((exit) => Effect.sync(() => Deferred.doneUnsafe(preparation, exit))),
    );
    this.#sessionPreparation = null;
    if (!this.#localSessionToken)
      return yield* new RemoteWorkflowError({ cause: new Error("The remote session did not open.") });
    if (!this.#peerBinding)
      return yield* new RemoteWorkflowError({ cause: new Error("The WebRTC fingerprint binding is unavailable.") });
    this.#sessionBinding = { ...this.#peerBinding };
    this.#setPeerAuthenticated(peerId, true);
    yield* HostPeerTransport.use((transport) =>
      transport.send(
        peerId,
        "rpc",
        encodeTeamProtocolV2Frame({
          version: 2,
          type: "auth-confirmed",
          clientNonce: frame.clientNonce,
          hostNonce: frame.hostNonce,
        }),
      ),
    );
    this.#pendingConnection = null;
  });

  readonly #handleRpc = Effect.fn("TeamHostPeer.handleRpc")(function* (
    this: TeamWebRtcHostPeer,
    data: string,
  ): Effect.fn.Return<void, RemoteWorkflowError, HostPeerTransport> {
    if (this.#sessionPreparation) yield* Deferred.await(this.#sessionPreparation);
    const peerId = this.#peerId;
    if (!peerId) return;
    const request = yield* remoteDecode(() => {
      try {
        const decoded = decodeTeamProtocolV2RpcFrame(data);
        if (decoded.type !== "request") throw new Error("The RPC frame is not a request.");
        return decoded;
      } catch (cause) {
        throw new Error("The client sent an invalid RPC frame.", { cause });
      }
    });
    const cached = this.#responses.get(request.requestId);
    if (cached) {
      yield* HostPeerTransport.use((transport) => transport.send(peerId, "rpc", cached));
      return;
    }
    const sessionId = this.#localSessionId;
    const inFlightKey = `${sessionId}\0${request.requestId}`;
    let responseOperation = this.#responsesInFlight.get(inFlightKey);
    if (!responseOperation) {
      responseOperation = yield* Effect.forkIn(
        this.#createRpcResponse(request).pipe(
          Effect.map(encodeRpcResponse),
          Effect.tap((response) =>
            Effect.sync(() => {
              if (this.#localSessionId === sessionId && !isReadRequest(request))
                this.#keepResponse(request.requestId, response);
            }),
          ),
        ),
        this.#runtime.scope,
        { startImmediately: false },
      );
      this.#responsesInFlight.set(inFlightKey, responseOperation);
      const pending = responseOperation;
      pending.addObserver(() => {
        if (this.#responsesInFlight.get(inFlightKey) === pending) this.#responsesInFlight.delete(inFlightKey);
      });
    }
    const response = yield* Fiber.join(responseOperation);
    if (this.#peerId !== peerId || this.#localSessionId !== sessionId) return;
    yield* HostPeerTransport.use((transport) => transport.send(peerId, "rpc", response));
  });

  #keepResponse(requestId: string, response: string): void {
    this.#forgetResponse(requestId);
    this.#responses.set(requestId, response);
    this.#responseCharacters += response.length;
    for (const oldest of this.#responses.keys()) {
      if (
        oldest === requestId ||
        (this.#responses.size <= MAXIMUM_KEPT_RESPONSES && this.#responseCharacters <= MAXIMUM_KEPT_RESPONSE_CHARACTERS)
      )
        return;
      this.#forgetResponse(oldest);
    }
  }

  #forgetResponse(requestId: string): void {
    const response = this.#responses.get(requestId);
    if (response === undefined) return;
    this.#responses.delete(requestId);
    this.#responseCharacters -= response.length;
  }

  #forgetResponses(): void {
    this.#responses.clear();
    this.#responseCharacters = 0;
  }

  readonly #createRpcResponse = Effect.fn("TeamHostPeer.createRpcResponse")(function* (
    this: TeamWebRtcHostPeer,
    request: Extract<TeamProtocolV2RpcFrame, { type: "request" }>,
  ): Effect.fn.Return<TeamProtocolV2RpcFrame, RemoteWorkflowError, HostPeerTransport> {
    return yield* Effect.gen({ self: this }, function* () {
      if (request.operation !== "http.request" || !isHttpRequest(request.payload)) {
        return yield* new RemoteWorkflowError({
          cause: new GatewayError(400, "unsupported_operation", "The Team API operation is not supported."),
        });
      }
      const result = yield* this.#dispatchHttpEffect(request.payload);
      return yield* remoteDecode(() =>
        decodeTeamProtocolV2RpcFrame({ version: 2, type: "response", requestId: request.requestId, result }),
      );
    }).pipe(
      Effect.catch(({ cause: error }) =>
        Effect.gen({ self: this }, function* () {
          const status =
            error instanceof GatewayError ? error.status : error instanceof TeamFileTooLargeError ? 413 : 500;
          return yield* remoteDecode(() =>
            decodeTeamProtocolV2RpcFrame({
              version: 2,
              type: "response",
              requestId: request.requestId,
              error: {
                code:
                  error instanceof GatewayError
                    ? error.code
                    : error instanceof TeamFileTooLargeError
                      ? "file_too_large"
                      : "host_error",
                message: error instanceof Error ? error.message : sourceText("error.remote.hostRequestFailed"),
                retryable: status >= 500,
                status,
              },
            }),
          );
        }),
      ),
    );
  });

  readonly #dispatchHttpEffect = Effect.fn("TeamHostPeer.dispatchHttp")(function* (
    this: TeamWebRtcHostPeer,
    input: HttpRequestPayload,
  ): Effect.fn.Return<TeamProtocolV2Json, RemoteWorkflowError, HostPeerTransport> {
    if (!this.#localApiPort || !this.#localSessionToken)
      return yield* new RemoteWorkflowError({
        cause: new GatewayError(401, "remote_session_missing", sourceText("error.remote.sessionNotReady")),
      });
    const url = yield* remoteDecode(() => new URL(input.path, `http://127.0.0.1:${this.#localApiPort}`));
    if (url.origin !== `http://127.0.0.1:${this.#localApiPort}` || !url.pathname.startsWith("/v1/")) {
      return yield* new RemoteWorkflowError({
        cause: new GatewayError(400, "invalid_operation_path", "The Team API path is invalid."),
      });
    }
    const peerId = this.#peerId;
    if (!peerId)
      return yield* new RemoteWorkflowError({
        cause: new GatewayError(503, "remote_disconnected", sourceText("error.remote.peerDisconnected")),
      });
    const baseline = input.capabilities?.includes(TEAM_CAPABILITY_BASELINE_CAPABILITY) ?? false;
    const lists = baseline ? readTeamCapabilitiesV10(input.capabilities, input.absent ?? []) : null;
    if (baseline && !lists)
      return yield* new RemoteWorkflowError({
        cause: new GatewayError(400, "protocol_error", "Invalid Team API protocol headers."),
      });
    const peerCapabilities = new Set(lists ? expandTeamCapabilitiesV10(lists) : (input.capabilities ?? []));
    const protocol = forwardedPeerProtocol(peerCapabilities);
    if (protocol === null)
      return yield* new RemoteWorkflowError({
        cause: new GatewayError(426, "client_update_required", sourceText("error.team.clientUpdateRequired")),
      });
    const capabilitiesChanged =
      peerCapabilities.size !== this.#peerCapabilities.size ||
      [...peerCapabilities].some((capability) => !this.#peerCapabilities.has(capability));
    this.#peerCapabilities = peerCapabilities;
    if (capabilitiesChanged) this.#sendAgentEventScope();
    const request = {
      url,
      peerId,
      peerCapabilities,
      protocol,
    };
    if (input.bodyTransferId) {
      return yield* this.#files.useReceived(peerId, input.bodyTransferId, (uploaded) =>
        this.#forwardHttpEffect(input, request, uploaded),
      );
    }
    return yield* this.#forwardHttpEffect(input, request, null);
  });

  readonly #forwardHttpEffect = Effect.fn("TeamHostPeer.forwardHttp")(function* (
    this: TeamWebRtcHostPeer,
    input: HttpRequestPayload,
    {
      url,
      peerId,
      peerCapabilities,
      protocol,
    }: { url: URL; peerId: string; peerCapabilities: Set<string>; protocol: number },
    uploaded: ReceivedWebRtcFile | null,
  ): Effect.fn.Return<TeamProtocolV2Json, RemoteWorkflowError, HostPeerTransport> {
    const requestBody =
      input.method === "GET"
        ? undefined
        : uploaded
          ? yield* remoteCall(() => openAsBlob(uploaded.path))
          : input.body === null
            ? undefined
            : yield* remoteDecode(() =>
                forwardedRequestBody(input.method, input.path, input.body, peerCapabilities, protocol),
              );
    const forwarded =
      protocol >= TEAM_PROTOCOL_V10
        ? encodeTeamCapabilitiesV10([...this.#peerCapabilities])
        : { capabilities: [...this.#peerCapabilities], absent: [] };
    return yield* Effect.acquireUseRelease(
      HostPeerTransport.use((transport) =>
        transport.fetch(url, {
          method: input.method,
          headers: {
            Authorization: `Bearer ${this.#localSessionToken}`,
            "Content-Type": uploaded?.mimeType ?? input.contentType ?? "application/json",
            "OpenBot-Protocol-Version": String(protocol),
            "OpenBot-App-Version": this.#appVersion,
            "OpenBot-Capabilities": forwarded.capabilities.join(","),
            ...(forwarded.absent.length ? { [TEAM_ABSENT_CAPABILITIES_HEADER]: forwarded.absent.join(",") } : {}),
            ...(this.#localSessionId ? { "X-OpenBot-WebRTC-Session": this.#localSessionId } : {}),
          },
          ...(requestBody === undefined ? {} : { body: requestBody }),
        }),
      ),
      (response) =>
        Effect.gen({ self: this }, function* () {
          const contentType = response.headers.get("content-type") ?? "";
          const isFile = response.headers.get("content-disposition")?.startsWith("attachment;") ?? false;
          const body =
            response.status === 204
              ? {}
              : contentType.includes("json") && !isFile
                ? yield* remoteCall(() => response.json())
                : null;
          if (!response.ok) {
            const record = isDynamicRecord(body) ? body : null;
            return yield* new RemoteWorkflowError({
              cause: new GatewayError(
                response.status,
                isString(record?.code) ? record.code : "team_api_error",
                isString(record?.error) ? record.error : `The host returned ${response.status}.`,
              ),
            });
          }
          if (response.status !== 204 && (isFile || !contentType.includes("json"))) {
            const name = contentDispositionFileName(response.headers.get("content-disposition"), "remote-file");
            const { transferId, size } = yield* this.#files.sendStream(peerId, {
              name,
              mimeType: contentType || "application/octet-stream",
              body: response.body ?? [],
            });
            return {
              status: response.status,
              body: null,
              file: { transferId, name, mimeType: contentType || "application/octet-stream", size },
            };
          }
          return yield* remoteDecode(() => ({
            status: response.status,
            body: forwardedResponseBody(input.method, input.path, response.status, body, peerCapabilities, protocol),
          }));
        }),
      (response) =>
        remoteCall(() => (response.body ? response.body.cancel() : Promise.resolve())).pipe(
          Effect.catch(() => Effect.void),
        ),
    );
  });

  #connectLocalEvents(token: string): void {
    if (!this.#localApiPort) return;
    if (this.#eventsReconnectTimer) clearTimeout(this.#eventsReconnectTimer);
    this.#eventsReconnectTimer = null;
    if (this.#eventsSocket) {
      this.#eventsSocket.close();
      this.#eventResetPending = true;
    }
    const socket = new webSockets.WebSocket(`ws://127.0.0.1:${this.#localApiPort}${TEAM_API_ROUTES.events}`, [
      "openbot-team-v1",
      `openbot-token.${token}`,
    ]);
    this.#eventsSocket = socket;
    socket.once("open", () => {
      this.#eventsReconnectAttempts = 0;
      this.#sendAgentEventScope();
      const pending = this.#pendingSyncControls;
      this.#pendingSyncControls = [];
      for (const control of pending) socket.send(control);
    });
    socket.on("message", (data, binary) => {
      if (binary || !this.#peerId) return;
      let frame: string;
      try {
        frame = forwardedEventFrame(JSON.parse(data.toString()), this.#nextEventSequence, this.#peerCapabilities);
      } catch {
        return;
      }
      const sequence = this.#nextEventSequence++;
      if (
        this.#events.size >= MAXIMUM_BUFFERED_EVENTS ||
        this.#eventCharacters + frame.length > MAXIMUM_BUFFERED_EVENT_CHARACTERS
      ) {
        this.#events.clear();
        this.#eventCharacters = 0;
      }
      this.#events.set(sequence, frame);
      this.#eventCharacters += frame.length;
      const sessionId = this.#localSessionId;
      if (sessionId && this.#eventSender !== sessionId) {
        this.#eventSender = sessionId;
        this.#dispatch(this.#sendEvents(sessionId));
      }
    });
    socket.once("error", () => socket.close());
    socket.once("close", () => {
      if (this.#eventsSocket !== socket) return;
      this.#eventsSocket = null;
      this.#pendingSyncControls = [];
      this.#eventResetPending = true;
      this.#scheduleLocalEventsReconnect();
    });
  }

  #sendAgentEventScope(): void {
    if (this.#eventsSocket?.readyState !== webSockets.WebSocket.OPEN) return;
    this.#eventsSocket.send(
      encodeTeamProtocolV1ClientEvent({
        type: "agent-event-scope",
        includeConversations: true,
        capabilities: TEAM_CURRENT_CAPABILITIES.filter((capability) => this.#peerCapabilities.has(capability)),
      }),
    );
  }

  #scheduleLocalEventsReconnect(): void {
    if (this.#eventsReconnectTimer || !this.#localSessionToken || !this.#localSessionId || !this.#peerId) return;
    const delay = Math.min(10_000, 250 * 2 ** this.#eventsReconnectAttempts++);
    this.#eventsReconnectTimer = setTimeout(() => {
      this.#eventsReconnectTimer = null;
      const token = this.#localSessionToken;
      if (token) this.#connectLocalEvents(token);
    }, delay);
  }

  readonly #handleEventControl = Effect.fn("TeamHostPeer.handleEventControl")(function* (
    this: TeamWebRtcHostPeer,
    data: string,
  ): Effect.fn.Return<void, RemoteWorkflowError, HostPeerTransport> {
    if (this.#sessionPreparation) yield* Deferred.await(this.#sessionPreparation);
    const frame = yield* remoteDecode(() => decodeTeamProtocolV2EventFrame(data));
    if (!this.#eventsSocket && this.#localSessionToken) this.#connectLocalEvents(this.#localSessionToken);
    if (frame.type === "event-control") {
      const control = frame.control;
      const socket = this.#eventsSocket?.readyState === webSockets.WebSocket.OPEN ? this.#eventsSocket : null;
      if (isSyncClientMessage(control)) {
        if (socket) socket.send(JSON.stringify(control));
        else if (this.#pendingSyncControls.length < MAXIMUM_PENDING_SYNC_CONTROLS)
          this.#pendingSyncControls.push(JSON.stringify(control));
        else return yield* new RemoteWorkflowError({ cause: new Error("Too many sync controls are waiting.") });
        return;
      }
      socket?.send(
        control.type === WORKFLOW_SPOT_CONTROL ? JSON.stringify(control) : encodeTeamProtocolV1ClientEvent(control),
      );
      return;
    }
    if (frame.type !== "event-ack")
      return yield* new RemoteWorkflowError({ cause: new Error("The event frame is not client control data.") });
  });

  readonly #sendEvents = Effect.fn("TeamHostPeer.sendEvents")(function* (
    this: TeamWebRtcHostPeer,
    sessionId: string,
  ): Effect.fn.Return<void, never, HostPeerTransport> {
    const send = (peerId: string, data: string) =>
      Effect.exit(HostPeerTransport.use((transport) => transport.send(peerId, "events", data))).pipe(
        Effect.map(Exit.isSuccess),
      );
    while (this.#localSessionId === sessionId && this.#peerId) {
      const peerId = this.#peerId;
      const sequence = this.#eventsSentThrough + 1;
      if (sequence >= this.#nextEventSequence) break;
      this.#eventsSentThrough = sequence;
      const frame = this.#events.get(sequence);
      this.#events.delete(sequence);
      if (frame !== undefined) this.#eventCharacters -= frame.length;
      if (frame === undefined) {
        this.#eventResetPending = true;
        continue;
      }
      if (this.#eventResetPending) {
        if (sequence + 1 < this.#nextEventSequence) continue;
        const reset = encodeTeamProtocolV2Frame({ version: 2, type: "event-reset", nextSequence: sequence });
        if (!(yield* send(peerId, reset))) continue;
        if (this.#localSessionId !== sessionId) break;
        this.#eventResetPending = false;
      }
      const sent = yield* send(peerId, frame);
      if (this.#localSessionId !== sessionId) break;
      if (!sent) this.#eventResetPending = true;
    }
    if (this.#eventSender === sessionId) this.#eventSender = null;
  });

  readonly #rejectAuthentication = Effect.fn("TeamHostPeer.rejectAuthentication")(function* (
    this: TeamWebRtcHostPeer,
    peerId: string,
    step: TeamProtocolV2AuthFrame["type"],
    cause: Cause.Cause<RemoteWorkflowError>,
  ) {
    if (peerId !== this.#peerId) return;
    if (!Cause.hasInterruptsOnly(cause))
      yield* reportOriginalFailure(cause, (failure) =>
        logger.warn(
          `A remote client did not pass the ${step} sign-in step (${authenticationFailureReason(failure)}). The server closed the connection.`,
        ),
      );
    yield* this.#failProtocol(peerId);
  });

  readonly #failProtocol = Effect.fn("TeamHostPeer.failProtocol")(function* (this: TeamWebRtcHostPeer, peerId: string) {
    if (peerId !== this.#peerId) return;
    this.#setPeerAuthenticated(peerId, false);
    yield* this.#closeLocalSession();
    yield* this.#bridge.disconnectPeer(peerId).pipe(Effect.catch(() => Effect.void));
  });

  readonly #handleDesktopSignal = Effect.fn("TeamHostPeer.handleDesktopSignal")(function* (
    this: TeamWebRtcHostPeer,
    data: string | ArrayBuffer,
  ): Effect.fn.Return<void, RemoteWorkflowError, HostPeerTransport> {
    if (this.#sessionPreparation) yield* Deferred.await(this.#sessionPreparation);
    const peerId = this.#peerId;
    if (!peerId || !this.#localApiPort || !this.#localSessionId) return;
    if (!isString(data)) {
      const frame = yield* remoteDecode(() => decodeRemoteDesktopSignalBinary(data));
      const socket = this.#desktopSockets.get(frame.streamId);
      if (socket?.readyState !== webSockets.WebSocket.OPEN) return;
      socket.send(frame.bytes, { binary: true });
      return;
    }
    const control = yield* remoteDecode(() => decodeRemoteDesktopSignalControl(data));
    if (control.type === "open") {
      yield* this.#openDesktopSocket(peerId, control.streamId, control.path);
      return;
    }
    const socket = this.#desktopSockets.get(control.streamId);
    if (!socket) return;
    if (control.type === "text" && socket.readyState === webSockets.WebSocket.OPEN) {
      socket.send(control.data);
    } else if (control.type === "close") {
      socket.close(sendableCloseCode(control.code), control.reason);
    }
  });

  readonly #openDesktopSocket = Effect.fn("TeamHostPeer.openDesktopSocket")(function* (
    this: TeamWebRtcHostPeer,
    peerId: string,
    streamId: string,
    path: string,
  ) {
    const url = yield* remoteDecode(() => new URL(path, `ws://127.0.0.1:${this.#localApiPort}`));
    const allowed =
      url.origin === `ws://127.0.0.1:${this.#localApiPort}` &&
      (/^\/v1\/remote-screen\/sessions\/[A-Za-z0-9-]+\/stream$/u.test(url.pathname) ||
        browserViewStreamSessionId(url.pathname) !== null);
    if (!allowed || this.#desktopSockets.size >= MAXIMUM_DESKTOP_STREAMS) {
      yield* HostPeerTransport.use((transport) =>
        transport.send(
          peerId,
          "desktop",
          encodeRemoteDesktopSignalControl({
            type: "error",
            streamId,
            message: allowed ? sourceText("error.remote.tooManyStreams") : "The remote desktop signal path is invalid.",
          }),
        ),
      ).pipe(Effect.catch(() => Effect.void));
      return;
    }
    this.#closeDesktopSocket(streamId);
    const sessionId = this.#localSessionId ?? "";
    const socket = yield* remoteDecode(
      () => new webSockets.WebSocket(url, { headers: { "X-OpenBot-WebRTC-Session": sessionId } }),
    );
    this.#desktopSockets.set(streamId, socket);
    socket.once("open", () => {
      this.#sendRecoverable(peerId, "desktop", encodeRemoteDesktopSignalControl({ type: "opened", streamId }));
    });
    socket.on("message", (message, binary) => {
      if (this.#desktopSockets.get(streamId) !== socket) return;
      if (binary) {
        this.#sendRecoverable(peerId, "desktop", encodeRemoteDesktopSignalBinary(streamId, rawDataBytes(message)));
      } else {
        this.#sendRecoverable(
          peerId,
          "desktop",
          encodeRemoteDesktopSignalControl({ type: "text", streamId, data: message.toString() }),
        );
      }
    });
    socket.once("close", (code, reason) => {
      if (this.#desktopSockets.get(streamId) !== socket) return;
      this.#desktopSockets.delete(streamId);
      this.#sendRecoverable(
        peerId,
        "desktop",
        encodeRemoteDesktopSignalControl({ type: "close", streamId, code, reason: reason.toString() }),
      );
    });
    socket.once("error", () => {
      this.#sendRecoverable(
        peerId,
        "desktop",
        encodeRemoteDesktopSignalControl({
          type: "error",
          streamId,
          message: sourceText("error.remote.streamSocketFailed"),
        }),
      );
    });
  });

  readonly #closeLocalSession = Effect.fn("TeamHostPeer.closeLocalSession")(function* (
    this: TeamWebRtcHostPeer,
    endLogicalSession = true,
  ) {
    const closingSessionId = this.#localSessionId;
    if (this.#peerId) this.#setPeerAuthenticated(this.#peerId, false);
    if (this.#sessionExpirationTimer) clearTimeout(this.#sessionExpirationTimer);
    this.#sessionExpirationTimer = null;
    this.#closeDesktopSockets();
    if (this.#eventsReconnectTimer) clearTimeout(this.#eventsReconnectTimer);
    this.#eventsReconnectTimer = null;
    this.#eventsReconnectAttempts = 0;
    this.#eventsSocket?.close();
    this.#eventsSocket = null;
    if (this.#localSessionId) {
      this.#store.closeRemoteSession(this.#localSessionId);
    }
    this.#localSessionId = null;
    this.#localSessionToken = null;
    this.#sessionMembershipId = null;
    this.#sessionBinding = null;
    this.#sessionPreparation = null;
    this.#authenticationCompletion = null;
    if (endLogicalSession && closingSessionId) {
      const closing = yield* Effect.forkIn(
        this.#closeSession(closingSessionId).pipe(Effect.catch(() => Effect.void)),
        this.#runtime.scope,
        { startImmediately: false },
      );
      this.#closingSessions.add(closing);
      closing.addObserver(() => this.#closingSessions.delete(closing));
    }
  });

  #sendRecoverable(peerId: string, channel: "desktop", data: string | ArrayBuffer): void {
    if (peerId !== this.#peerId) return;
    this.#dispatch(
      HostPeerTransport.use((transport) => transport.send(peerId, channel, data)).pipe(Effect.catch(() => Effect.void)),
    );
  }

  #closeDesktopSocket(streamId: string): void {
    const socket = this.#desktopSockets.get(streamId);
    this.#desktopSockets.delete(streamId);
    socket?.close(1000, "Remote desktop signal stopped");
  }

  #closeDesktopSockets(): void {
    for (const streamId of [...this.#desktopSockets.keys()]) this.#closeDesktopSocket(streamId);
  }
}

interface HttpRequestPayload {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  body: TeamProtocolV2Json;
  bodyTransferId?: string;
  contentType?: string;
  capabilities?: string[];
  absent?: string[];
}

function isReadRequest(request: Extract<TeamProtocolV2RpcFrame, { type: "request" }>): boolean {
  return request.operation === "http.request" && isHttpRequest(request.payload) && request.payload.method === "GET";
}

function isHttpRequest(value: TeamProtocolV2Json): value is TeamProtocolV2Json & HttpRequestPayload {
  if (!isDynamicRecord(value)) return false;
  const method = value.method;
  return (
    (method === "GET" || method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE") &&
    isString(value.path) &&
    value.path.length <= 2_048 &&
    Object.hasOwn(value, "body") &&
    (value.capabilities === undefined ||
      (Array.isArray(value.capabilities) &&
        value.capabilities.length <=
          TEAM_PROTOCOL_CAPABILITY_LIMITS[
            value.capabilities.includes(TEAM_CAPABILITY_BASELINE_CAPABILITY)
              ? TEAM_PROTOCOL_V10
              : value.capabilities.includes(TEAM_LONG_CAPABILITY_LISTS_CAPABILITY)
                ? 9
                : value.capabilities.includes(TEAM_PI_MUSE_CAPABILITY) ||
                    value.capabilities.includes(TEAM_OPEN_PROVIDERS_CAPABILITY)
                  ? 7
                  : 1
          ] &&
        value.capabilities.every(isString))) &&
    (value.absent === undefined ||
      (Array.isArray(value.absent) &&
        value.absent.length <= TEAM_PROTOCOL_V10_ABSENT_LIMIT &&
        value.absent.every(isString))) &&
    (value.bodyTransferId === undefined || isString(value.bodyTransferId)) &&
    (value.contentType === undefined || isString(value.contentType))
  );
}

function encodeRpcResponse(response: TeamProtocolV2RpcFrame): string {
  try {
    return encodeTeamProtocolV2Frame(response);
  } catch {
    return encodeTeamProtocolV2Frame({
      version: 2,
      type: "response",
      requestId: response.requestId,
      error: {
        code: "response_too_large",
        message: sourceText("error.remote.responseTooLarge"),
        retryable: false,
        status: 413,
      },
    });
  }
}

function authenticationFailureReason(failure: unknown): string {
  let error = failure;
  for (let depth = 0; depth < 4 && isDynamicRecord(error); depth += 1) {
    if (isString(error.code) && /^[A-Z][A-Z0-9_]{2,}$/u.test(error.code))
      return isString(error.claim) ? `${error.code} ${error.claim}` : error.code;
    error = error.cause;
  }
  return failure instanceof Error ? failure.message : "unknown";
}

function authenticationFrame(data: string): TeamProtocolV2AuthFrame | null {
  try {
    return decodeTeamProtocolV2AuthFrame(data);
  } catch {
    return null;
  }
}

class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
