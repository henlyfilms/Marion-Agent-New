import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as EffectAcpAgent from "effect-acp/agent";
import * as AcpErrors from "effect-acp/errors";
import type * as AcpSchema from "effect-acp/schema";

import {
  OLLAMA_AGENT_ACCESS_OPTION,
  OLLAMA_AGENT_CONFIG_ENV,
  OLLAMA_AGENT_FULL_ACCESS,
  OLLAMA_AGENT_MODE_OPTION,
  OLLAMA_AGENT_MODEL_OPTION,
  OLLAMA_AGENT_STEER_METHOD,
  OLLAMA_AGENT_WORKSPACE_ACCESS,
  OllamaAgentConfigJson,
  OllamaSteerRequest,
} from "./agentConfig.ts";
import { readSession, removeSession, type StoredSession } from "./sessionStore.ts";
import {
  closeOpenWork,
  runTurn,
  saveSession,
  type ActiveTurn,
  type AgentHost,
  type AgentSession,
  type TurnEnv,
  type TurnRequest,
} from "./turn.ts";

const BUILD_MODE = "default";
const PLAN_MODE = "plan";

export class OllamaAgentStartError extends Schema.TaggedError<OllamaAgentStartError>()(
  "OllamaAgentStartError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "The Ollama agent did not get its settings from Marion Code.";
  }
}

const configOptions = (
  host: AgentHost,
  session: AgentSession,
): ReadonlyArray<AcpSchema.SessionConfigOption> => [
  {
    type: "select",
    configId: OLLAMA_AGENT_MODEL_OPTION,
    name: "Model",
    category: "model",
    currentValue: session.model,
    options: host.config.models.map(({ name }) => ({ value: name, name })),
  },
  {
    type: "select",
    configId: OLLAMA_AGENT_MODE_OPTION,
    name: "Mode",
    category: "mode",
    currentValue: session.planMode ? PLAN_MODE : BUILD_MODE,
    options: [
      { value: BUILD_MODE, name: "Build" },
      { value: PLAN_MODE, name: "Plan" },
    ],
  },
  {
    type: "select",
    configId: OLLAMA_AGENT_ACCESS_OPTION,
    name: "File access",
    currentValue: session.fullAccess ? OLLAMA_AGENT_FULL_ACCESS : OLLAMA_AGENT_WORKSPACE_ACCESS,
    options: [
      { value: OLLAMA_AGENT_WORKSPACE_ACCESS, name: "Thread folders" },
      { value: OLLAMA_AGENT_FULL_ACCESS, name: "All folders" },
    ],
  },
];

const turnRequest = (prompt: AcpSchema.PromptRequest["prompt"]): TurnRequest => {
  const text: Array<string> = [];
  const images: Array<string> = [];
  for (const block of prompt) {
    if (block.type === "text" && "text" in block && typeof block.text === "string") {
      text.push(block.text);
    } else if (block.type === "image" && "data" in block && typeof block.data === "string") {
      images.push(block.data);
    } else if (block.type === "resource_link" && "uri" in block) {
      text.push(`[Link: ${String(block.uri)}]`);
    } else if (
      block.type === "resource" &&
      "resource" in block &&
      typeof block.resource === "object" &&
      block.resource !== null &&
      "text" in block.resource &&
      typeof block.resource.text === "string"
    ) {
      text.push(block.resource.text);
    }
  }
  return { text: text.join("\n\n"), images };
};

interface SessionFolders {
  readonly cwd: string;
  readonly additionalDirectories?: ReadonlyArray<string>;
  readonly mcpServers?: AcpSchema.NewSessionRequest["mcpServers"];
}

export const runOllamaAgent = Effect.gen(function* () {
  const processEnvironment = yield* HostProcess.Environment;
  const config = yield* Schema.decodeUnknownEffect(OllamaAgentConfigJson)(
    processEnvironment[OLLAMA_AGENT_CONFIG_ENV],
  ).pipe(Effect.mapError((cause) => new OllamaAgentStartError({ cause })));
  const {
    [OLLAMA_AGENT_CONFIG_ENV]: _config,
    ELECTRON_RUN_AS_NODE: _runAsNode,
    ...environment
  } = processEnvironment;
  const platform = yield* HostProcess.Platform;
  const agent = yield* EffectAcpAgent.AcpAgent;
  const random = yield* SecureRandom.SecureRandom;
  const agentScope = yield* Effect.scope;
  const sessions = new Map<string, AgentSession>();
  const host: AgentHost = {
    config,
    client: agent.client,
    environment,
    platform,
    openMcp: Effect.fn("OllamaAgent.openMcp")(function* (connect) {
      const scope = yield* Scope.fork(agentScope);
      const toolset = yield* connect.pipe(
        Scope.provide(scope),
        Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
      );
      return { toolset, close: Scope.close(scope, Exit.void) };
    }),
  };

  const closeMcp = Effect.fn("OllamaAgent.closeMcp")(function* (session: AgentSession) {
    const open = session.mcp;
    session.mcp = undefined;
    if (open !== undefined) yield* open.close;
  });

  const storeFailure = (cause: { readonly message: string }) =>
    AcpErrors.AcpRequestError.internalError(cause.message);

  const openSession = Effect.fn("OllamaAgent.openSession")(function* (
    id: string,
    folders: SessionFolders,
    stored?: StoredSession,
  ) {
    const previous = sessions.get(id);
    if (previous !== undefined) yield* closeMcp(previous);
    const storedModel = config.models.find(({ name }) => name === stored?.model)?.name;
    const session: AgentSession = {
      id,
      cwd: folders.cwd,
      additionalDirectories: folders.additionalDirectories ?? [],
      mcpServers: folders.mcpServers ?? [],
      model: storedModel ?? config.defaultModel,
      planMode: false,
      fullAccess: false,
      messages: stored?.messages ?? [],
      tokenRatio: previous?.tokenRatio ?? 1,
      turn: previous?.turn,
      mcp: undefined,
    };
    sessions.set(id, session);
    yield* agent.client.sessionUpdate({
      sessionId: id,
      update: {
        sessionUpdate: "available_commands_update",
        availableCommands: [{ name: "compact", description: "Make the history shorter" }],
      },
    });
    return session;
  });

  const readStored = Effect.fn("OllamaAgent.readStored")(function* (id: string) {
    const stored = yield* readSession(config.sessionDirectory, id).pipe(
      Effect.mapError(storeFailure),
    );
    if (stored === undefined) {
      return yield* AcpErrors.AcpRequestError.resourceNotFound(
        "This Ollama session has no saved history, so it cannot continue.",
      );
    }
    return stored;
  });

  const knownSession = Effect.fn("OllamaAgent.knownSession")(function* (id: string) {
    const session = sessions.get(id);
    if (session === undefined) {
      return yield* AcpErrors.AcpRequestError.resourceNotFound("This Ollama session is not open.");
    }
    return session;
  });

  const provideTurn = yield* Effect.context<TurnEnv>();

  yield* agent.handleInitialize(() =>
    Effect.succeed({
      protocolVersion: 2,
      info: { name: "marion-code-ollama", title: "Ollama", version: "1.0.0" },
      capabilities: {
        session: {
          prompt: { image: {}, embeddedContext: {} },
          mcp: { stdio: {}, http: {} },
          fork: {},
          delete: {},
          additionalDirectories: {},
        },
      },
    }),
  );

  yield* agent.handleCreateSession((request) =>
    Effect.gen(function* () {
      const session = yield* openSession(`ollama-${yield* random.uuidV4()}`, request);
      yield* saveSession(host, session).pipe(Effect.mapError(storeFailure));
      return { sessionId: session.id, configOptions: configOptions(host, session) };
    }).pipe(Effect.provideContext(provideTurn)),
  );

  yield* agent.handleResumeSession((request) =>
    Effect.gen(function* () {
      const open = sessions.get(request.sessionId);
      if (open?.turn !== undefined) {
        return yield* AcpErrors.AcpRequestError.invalidRequest("This Ollama session works now.");
      }
      const session = yield* openSession(
        request.sessionId,
        request,
        yield* readStored(request.sessionId),
      );
      return { configOptions: configOptions(host, session) };
    }).pipe(Effect.provideContext(provideTurn)),
  );

  yield* agent.handleForkSession((request) =>
    Effect.gen(function* () {
      const stored = yield* readStored(request.sessionId);
      const session = yield* openSession(`ollama-${yield* random.uuidV4()}`, request, stored);
      yield* saveSession(host, session).pipe(Effect.mapError(storeFailure));
      return { sessionId: session.id, configOptions: configOptions(host, session) };
    }).pipe(Effect.provideContext(provideTurn)),
  );

  yield* agent.handleCloseSession((request) =>
    Effect.gen(function* () {
      const session = sessions.get(request.sessionId);
      if (session === undefined) return {};
      sessions.delete(session.id);
      if (session.turn !== undefined) yield* Deferred.succeed(session.turn.cancel, undefined);
      yield* closeMcp(session);
      return {};
    }),
  );

  yield* agent.handleDeleteSession((request) =>
    Effect.gen(function* () {
      const session = sessions.get(request.sessionId);
      sessions.delete(request.sessionId);
      if (session?.turn !== undefined) yield* Deferred.succeed(session.turn.cancel, undefined);
      if (session !== undefined) yield* closeMcp(session);
      yield* removeSession(config.sessionDirectory, request.sessionId);
      return {};
    }).pipe(Effect.provideContext(provideTurn)),
  );

  yield* agent.handleSetSessionConfigOption((request) =>
    Effect.gen(function* () {
      const session = yield* knownSession(request.sessionId);
      const invalid = AcpErrors.AcpRequestError.invalidParams(
        `The value of ${request.configId} is not available.`,
      );
      const value = request.value;
      switch (request.configId) {
        case OLLAMA_AGENT_MODEL_OPTION: {
          const model = config.models.find(({ name }) => name === value);
          if (model === undefined) return yield* invalid;
          if (model.name !== session.model) session.tokenRatio = 1;
          session.model = model.name;
          break;
        }
        case OLLAMA_AGENT_MODE_OPTION:
          if (value !== BUILD_MODE && value !== PLAN_MODE) return yield* invalid;
          session.planMode = value === PLAN_MODE;
          break;
        case OLLAMA_AGENT_ACCESS_OPTION:
          if (value !== OLLAMA_AGENT_WORKSPACE_ACCESS && value !== OLLAMA_AGENT_FULL_ACCESS) {
            return yield* invalid;
          }
          session.fullAccess = value === OLLAMA_AGENT_FULL_ACCESS;
          break;
        default:
          return yield* invalid;
      }
      return { configOptions: configOptions(host, session) };
    }),
  );

  yield* agent.handlePrompt((request) =>
    Effect.gen(function* () {
      const session = yield* knownSession(request.sessionId);
      if (session.turn !== undefined) {
        return yield* AcpErrors.AcpRequestError.invalidRequest("This Ollama session works now.");
      }
      const turn: ActiveTurn = {
        cancel: yield* Deferred.make<void>(),
        steers: [],
        acceptsSteers: true,
        openToolCallId: undefined,
        partialReply: "",
      };
      session.turn = turn;
      const finish = Effect.gen(function* () {
        turn.acceptsSteers = false;
        closeOpenWork(session, turn);
        if (turn.openToolCallId !== undefined) {
          yield* agent.client
            .sessionUpdate({
              sessionId: session.id,
              update: {
                sessionUpdate: "tool_call_update",
                toolCallId: turn.openToolCallId,
                status: "failed",
              },
            })
            .pipe(Effect.ignore);
        }
        if (sessions.has(session.id)) {
          yield* saveSession(host, session).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("The history of an Ollama session was not saved", { cause }),
            ),
          );
        }
        session.turn = undefined;
      });
      const outcome = yield* Effect.raceFirst(
        runTurn(host, session, turn, turnRequest(request.prompt)).pipe(
          Effect.as("end_turn" as const),
        ),
        Deferred.await(turn.cancel).pipe(Effect.as("cancelled" as const)),
      ).pipe(Effect.ensuring(finish), Effect.result);
      if (Result.isFailure(outcome)) {
        yield* Effect.logWarning("An Ollama turn failed", { cause: outcome.failure });
        return yield* AcpErrors.AcpRequestError.internalError(outcome.failure.message);
      }
      yield* agent.client.sessionUpdate({
        sessionId: session.id,
        update: { sessionUpdate: "state_update", state: "idle", stopReason: outcome.success },
      });
      return {};
    }).pipe(Effect.provideContext(provideTurn)),
  );

  yield* agent.handleCancel(({ sessionId }) =>
    Effect.suspend(() => {
      const turn = sessions.get(sessionId)?.turn;
      return turn === undefined
        ? Effect.void
        : Deferred.succeed(turn.cancel, undefined).pipe(Effect.asVoid);
    }),
  );

  yield* agent.handleExtRequest(
    OLLAMA_AGENT_STEER_METHOD,
    OllamaSteerRequest,
    Effect.fn("OllamaAgent.steer")(function* ({ sessionId, text }) {
      const turn = sessions.get(sessionId)?.turn;
      if (turn === undefined || !turn.acceptsSteers) {
        return yield* AcpErrors.AcpRequestError.invalidRequest(
          "The work ended before the message arrived.",
        );
      }
      turn.steers.push(text);
      return {};
    }),
  );

  yield* Stream.runDrain(agent.raw.notifications);
}).pipe(Effect.provide(EffectAcpAgent.layerStdio()), Effect.scoped);
