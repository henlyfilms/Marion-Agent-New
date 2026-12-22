import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SecureRandom from "effect/crypto/SecureRandom";
import type * as HttpClient from "effect/http/HttpClient";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpAgent from "effect-acp/agent";
import type * as AcpSchema from "effect-acp/schema";

import type { OllamaAgentConfig } from "./agentConfig.ts";
import {
  compactedMessages,
  removeOldToolResults,
  sessionRecord,
  SUMMARY_INSTRUCTIONS,
} from "./compaction.ts";
import {
  chooseContextWindow,
  estimateTokens,
  isServerOnThisComputer,
  promptLimit,
  toolOutputCharacters,
} from "./contextWindow.ts";
import { connectMcpTools, prepareMcpTool, type McpToolset } from "./mcpTools.ts";
import {
  isContextFullError,
  isToolParseError,
  isToolsUnsupportedError,
  type OllamaChatError,
  showOllamaModel,
  streamOllamaChat,
  type OllamaChatReply,
  type OllamaMessage,
  type OllamaModelDetails,
  type OllamaToolCall,
  type OllamaToolDefinition,
} from "./ollamaChat.ts";
import { writeSession, type SessionStoreError } from "./sessionStore.ts";
import { buildSystemPrompt } from "./systemPrompt.ts";
import { builtInTools, isBuiltInTool, prepareBuiltInTool, type ToolContext } from "./toolset.ts";
import type { PreparedTool, ToolResult, ToolView } from "./toolTypes.ts";

const MOST_BAD_REPLIES_IN_A_ROW = 2;
const MOST_BAD_REPLIES_IN_A_TURN = 6;
const REPEATS_BEFORE_NOTE = 3;
const REPEATS_BEFORE_STOP = 10;
const MOST_LENGTH_STOPS = 2;
const CHARACTERS_PER_TOKEN = 3.5;
const STOPPED_BY_USER = "The user stopped the work before this tool was complete.";

export interface ActiveTurn {
  readonly cancel: Deferred.Deferred<void>;
  readonly steers: Array<string>;
  readonly requests: Array<OllamaMessage>;
  acceptsSteers: boolean;
  openToolCallId: string | undefined;
  partialReply: string;
}

export interface AgentSession {
  readonly id: string;
  cwd: string;
  additionalDirectories: ReadonlyArray<string>;
  mcpServers: NonNullable<AcpSchema.NewSessionRequest["mcpServers"]>;
  model: string;
  planMode: boolean;
  fullAccess: boolean;
  messages: ReadonlyArray<OllamaMessage>;
  tokenRatio: number;
  turn: ActiveTurn | undefined;
  deleted: boolean;
  mcp: { readonly toolset: McpToolset; readonly close: Effect.Effect<void> } | undefined;
}

export interface AgentHost {
  readonly config: OllamaAgentConfig;
  readonly client: EffectAcpAgent.AcpAgent["Service"]["client"];
  readonly environment: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly openMcp: (
    connect: Effect.Effect<McpToolset, never, TurnEnv | Scope.Scope>,
  ) => Effect.Effect<NonNullable<AgentSession["mcp"]>, never, TurnEnv>;
}

export type TurnEnv =
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | Path.Path
  | SecureRandom.SecureRandom;

export class TurnError extends Schema.TaggedError<TurnError>()("TurnError", {
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

const newId = Effect.fn("OllamaTurn.newId")(function* (prefix: string) {
  return `${prefix}-${yield* (yield* SecureRandom.SecureRandom).uuidV4()}`;
});

const sendUpdate = (
  host: AgentHost,
  session: AgentSession,
  update: AcpSchema.SessionNotification["update"],
): Effect.Effect<void> =>
  host.client.sessionUpdate({ sessionId: session.id, update }).pipe(Effect.orDie);

export const saveSession = (
  host: AgentHost,
  session: AgentSession,
): Effect.Effect<void, SessionStoreError, FileSystem.FileSystem | Path.Path> =>
  writeSession(host.config.sessionDirectory, {
    version: 1,
    id: session.id,
    model: session.model,
    messages: session.messages,
  });

const save = (host: AgentHost, session: AgentSession) =>
  saveSession(host, session).pipe(
    Effect.mapError((cause) => new TurnError({ detail: cause.message, cause })),
  );

const addMessage = (session: AgentSession, message: OllamaMessage): void => {
  session.messages = [...session.messages, message];
};

const addRequest = (session: AgentSession, turn: ActiveTurn, message: OllamaMessage): void => {
  addMessage(session, message);
  turn.requests.push(message);
};

const combinedRequest = (turn: ActiveTurn): OllamaMessage | undefined => {
  if (turn.requests.length === 0) return undefined;
  const images = turn.requests.flatMap((message) => message.images ?? []);
  return {
    role: "user",
    content: turn.requests.map((message) => message.content).join("\n\n"),
    ...(images.length === 0 ? {} : { images }),
  };
};

export function closeOpenWork(session: AgentSession, turn: ActiveTurn): void {
  if (turn.partialReply.trim().length > 0) {
    addMessage(session, { role: "assistant", content: turn.partialReply });
    turn.partialReply = "";
  }
  const lastReply = session.messages.findLastIndex((message) => message.role === "assistant");
  const calls = session.messages[lastReply]?.tool_calls ?? [];
  const answered = session.messages.slice(lastReply + 1).filter((item) => item.role === "tool");
  for (const call of calls.slice(answered.length)) {
    addMessage(session, toolMessage(call, STOPPED_BY_USER));
  }
}

const toolMessage = (call: OllamaToolCall, content: string): OllamaMessage => ({
  role: "tool",
  content,
  tool_name: call.function.name,
  ...(call.id === undefined ? {} : { tool_call_id: call.id }),
});

const describeChatError = (model: string, error: OllamaChatError): TurnError => {
  if (isToolsUnsupportedError(error)) return new TurnError({ detail: noToolsMessage(model) });
  if (error.status === 404) {
    return new TurnError({
      detail: `The model ${model} is not installed in Ollama. Install it with \`ollama pull ${model}\`, or choose another model.`,
      cause: error,
    });
  }
  return new TurnError({
    detail:
      error.reason === "rejected" ? `Ollama refused the request: ${error.detail}` : error.detail,
    cause: error,
  });
};

const noToolsMessage = (model: string): string =>
  `The model ${model} cannot use tools, so it cannot work as a Builder. Choose a model with tool support, for example qwen3.`;

const looksLikeToolCall = (content: string, knownTool: (name: string) => boolean): boolean => {
  const trimmed = content
    .trim()
    .replace(/^```(?:json|tool_call)?\s*/i, "")
    .replace(/\s*```$/, "");
  if (/^<(?:tool_call|function)[=>\s]/i.test(trimmed)) return true;
  if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return false;
  const name = /^\{\s*"(?:name|function|tool)"\s*:\s*"([^"]+)"/.exec(trimmed)?.[1];
  return name !== undefined && knownTool(name);
};

const withoutOldThinking = (
  messages: ReadonlyArray<OllamaMessage>,
): ReadonlyArray<OllamaMessage> => {
  const request = messages.findLastIndex((message) => message.role === "user");
  return messages.map((message, index) => {
    if (index > request || message.thinking === undefined) return message;
    const { thinking: _thinking, ...rest } = message;
    return rest;
  });
};

const canDo = (details: OllamaModelDetails, capability: string): boolean =>
  details.capabilities === undefined || details.capabilities.includes(capability);

const withoutImages = (message: OllamaMessage): OllamaMessage => {
  const { images: _images, ...rest } = message;
  return rest;
};

interface TurnSetup {
  readonly readsImages: boolean;
  readonly numCtx: number;
  readonly limit: number;
  readonly system: OllamaMessage;
  readonly tools: ReadonlyArray<OllamaToolDefinition>;
  readonly toolContext: ToolContext;
  readonly toolset: McpToolset;
}

const contextWindowFor = (host: AgentHost, model: string, details: OllamaModelDetails): number =>
  chooseContextWindow({
    details,
    configured: host.config.contextWindow,
    environmentValue: host.environment.OLLAMA_CONTEXT_LENGTH,
    modelSizeBytes: host.config.models.find((entry) => entry.name === model)?.sizeBytes,
    totalMemoryBytes: host.config.totalMemoryBytes,
    serverOnThisComputer: isServerOnThisComputer(host.config.baseUrl),
  });

const isReadOnlyMcpTool = (toolset: McpToolset, name: string): boolean =>
  toolset.tools.get(name)?.tool.annotations?.readOnlyHint === true;

const setUpTurn = Effect.fn("OllamaTurn.setUpTurn")(function* (
  host: AgentHost,
  session: AgentSession,
  details: OllamaModelDetails,
): Effect.fn.Return<TurnSetup, TurnError, TurnEnv> {
  const numCtx = contextWindowFor(host, session.model, details);
  session.mcp ??= yield* host.openMcp(
    connectMcpTools(session.mcpServers, { cwd: session.cwd, environment: host.environment }),
  );
  const { toolset } = session.mcp;
  const access = {
    cwd: session.cwd,
    additionalDirectories: session.additionalDirectories,
    fullAccess: session.fullAccess,
  };
  const system: OllamaMessage = {
    role: "system",
    content: yield* buildSystemPrompt({
      access,
      planMode: session.planMode,
      platform: host.platform,
      rulesCharacters: Math.floor(numCtx * CHARACTERS_PER_TOKEN * 0.15),
      unavailableServers: toolset.unavailableServers,
    }),
  };
  const tools = [
    ...builtInTools(session.planMode),
    ...[...toolset.tools]
      .filter(([name]) => !session.planMode || isReadOnlyMcpTool(toolset, name))
      .map(([, connected]) => connected.definition),
  ];
  const limit = promptLimit(numCtx, host.config.compactionWindow);
  if (estimateTokens([system], tools) >= limit * 0.9) {
    return yield* new TurnError({
      detail: `The context window of ${numCtx} tokens is too small for the tools and rules of this thread. Set a larger context window in the Ollama provider settings, or choose a model with a larger context window.`,
    });
  }
  return {
    readsImages: canDo(details, "vision"),
    numCtx,
    limit,
    system,
    tools,
    toolset,
    toolContext: {
      access,
      planMode: session.planMode,
      outputCharacters: toolOutputCharacters(numCtx),
      environment: host.environment,
      platform: host.platform,
      showSteps: (steps) =>
        sendUpdate(host, session, {
          sessionUpdate: "plan_update",
          plan: {
            type: "items",
            planId: "steps",
            entries: steps.map((entry) => ({
              content: entry.step,
              priority: "medium",
              status: entry.status,
            })),
          },
        }),
      showPlan: (markdown) =>
        sendUpdate(host, session, {
          sessionUpdate: "plan_update",
          plan: { type: "markdown", planId: "plan", content: markdown },
        }),
    },
  };
});

const sentHistory = (
  setup: TurnSetup,
  messages: ReadonlyArray<OllamaMessage>,
): ReadonlyArray<OllamaMessage> => {
  const history = withoutOldThinking(messages);
  return setup.readsImages ? history : history.map((message) => withoutImages(message));
};

const usedTokens = (
  session: AgentSession,
  setup: TurnSetup,
  messages: ReadonlyArray<OllamaMessage> = session.messages,
): number =>
  Math.ceil(
    estimateTokens([setup.system, ...sentHistory(setup, messages)], setup.tools) *
      session.tokenRatio,
  );

const contextFull = (numCtx: number) =>
  new TurnError({
    detail: `The context window of ${numCtx} tokens is full, and a shorter history does not fit. Set a larger context window in the Ollama provider settings, or start a new thread.`,
  });

const summarize = Effect.fn("OllamaTurn.summarize")(function* (
  host: AgentHost,
  session: AgentSession,
  setup: TurnSetup,
): Effect.fn.Return<string, TurnError, TurnEnv> {
  const recordCharacters = Math.floor(
    (setup.limit * CHARACTERS_PER_TOKEN * 0.8) / Math.max(1, session.tokenRatio),
  );
  const reply = yield* streamOllamaChat(
    {
      baseUrl: host.config.baseUrl,
      model: session.model,
      messages: [
        { role: "system", content: SUMMARY_INSTRUCTIONS },
        { role: "user", content: sessionRecord(session.messages, recordCharacters) },
      ],
      tools: [],
      numCtx: setup.numCtx,
    },
    () => Effect.void,
  ).pipe(Effect.mapError((error) => describeChatError(session.model, error)));
  if (reply.content.trim().length === 0) {
    return yield* new TurnError({
      detail: `The model ${session.model} did not write a summary, so the history was not made shorter. Start a new thread, or choose another model.`,
    });
  }
  return reply.content;
});

const compact = Effect.fn("OllamaTurn.compact")(function* (
  host: AgentHost,
  session: AgentSession,
  setup: TurnSetup,
  turn: ActiveTurn,
  options: { readonly withSummary: boolean },
): Effect.fn.Return<void, TurnError, TurnEnv> {
  if (session.messages.length === 0) return;
  const compactionId = yield* newId("compaction");
  const report = (status: "in_progress" | "completed" | "failed" | "cancelled") =>
    sendUpdate(host, session, { sessionUpdate: "compaction_update", compactionId, status });
  yield* report("in_progress");
  yield* Effect.gen(function* () {
    const shorter = removeOldToolResults(session.messages);
    if (!options.withSummary && usedTokens(session, setup, shorter) <= setup.limit * 0.7) {
      session.messages = shorter;
    } else {
      const summary = yield* summarize(host, session, setup);
      const messages = compactedMessages(
        summary,
        combinedRequest(turn),
        Math.floor(setup.limit * CHARACTERS_PER_TOKEN * 0.3),
      );
      if (usedTokens(session, setup, messages) > setup.limit) {
        return yield* contextFull(setup.numCtx);
      }
      session.messages = messages;
    }
    yield* save(host, session);
  }).pipe(
    Effect.tapError(() => report("failed")),
    Effect.onInterrupt(() => report("cancelled")),
  );
  yield* report("completed");
  yield* reportUsage(host, session, setup, usedTokens(session, setup));
});

const reportUsage = (
  host: AgentHost,
  session: AgentSession,
  setup: TurnSetup,
  used: number,
): Effect.Effect<void> =>
  sendUpdate(host, session, { sessionUpdate: "usage_update", used, size: setup.numCtx });

const viewUpdate = (view: ToolView) => ({
  title: view.title,
  kind: view.kind,
  rawInput: view.rawInput,
  ...(view.path === undefined ? {} : { locations: [{ path: view.path }] }),
  ...(view.change === undefined
    ? {}
    : {
        content: [
          {
            type: "diff" as const,
            changes: [{ operation: view.change.operation, path: view.change.path }],
            ...(view.change.patch === undefined
              ? {}
              : { patch: { format: "git_patch" as const, text: view.change.patch } }),
          },
        ],
      }),
  ...(view.fromMcpServer === undefined ? {} : { _meta: { is_mcp_tool_call: true } }),
});

const requestPermission = Effect.fn("OllamaTurn.requestPermission")(function* (
  host: AgentHost,
  session: AgentSession,
  toolCallId: string,
  view: ToolView,
) {
  const response = yield* host.client
    .requestPermission({
      sessionId: session.id,
      title: view.title,
      subject: {
        type: "tool_call",
        toolCall: { toolCallId, status: "pending", ...viewUpdate(view) },
      },
      options: [
        { optionId: "allow-once", name: "Allow once", kind: "allow_once" },
        { optionId: "reject-once", name: "Reject", kind: "reject_once" },
      ],
    })
    .pipe(Effect.orDie);
  return response.outcome.outcome === "selected" && response.outcome.optionId === "allow-once";
});

const FAILED_TOOL_KINDS: Readonly<Record<string, ToolView["kind"]>> = {
  read_file: "read",
  list_files: "search",
  search_text: "search",
  edit_file: "edit",
  write_file: "edit",
  run_command: "execute",
};

const failedToolView = (call: OllamaToolCall): ToolView => {
  const input = call.function.arguments;
  const field = (name: string): string | undefined => {
    const value =
      typeof input === "object" && input !== null ? Reflect.get(input, name) : undefined;
    return typeof value === "string" ? value : undefined;
  };
  const path = field("path");
  const command = field("command");
  return {
    title: command ?? (path === undefined ? call.function.name : `${call.function.name} ${path}`),
    kind: FAILED_TOOL_KINDS[call.function.name] ?? "other",
    rawInput: {
      ...(path === undefined ? {} : { path }),
      ...(command === undefined ? {} : { command }),
    },
  };
};

interface FinishedCall {
  readonly text: string;
  readonly malformed: boolean;
}

const runToolCall = Effect.fn("OllamaTurn.runToolCall")(function* (
  host: AgentHost,
  session: AgentSession,
  turn: ActiveTurn,
  setup: TurnSetup,
  call: OllamaToolCall,
): Effect.fn.Return<FinishedCall, never, TurnEnv> {
  const toolCallId = yield* newId("call");
  const connected = setup.toolset.tools.get(call.function.name);
  let mcpConnectionLost = false;
  const offered =
    connected !== undefined &&
    setup.tools.some((tool) => tool.function.name === call.function.name);
  const prepare: Effect.Effect<
    PreparedTool<TurnEnv>,
    Effect.Error<ReturnType<typeof prepareBuiltInTool>>,
    TurnEnv
  > = offered && !isBuiltInTool(call.function.name, session.planMode)
    ? prepareMcpTool(connected, call, setup.toolContext.outputCharacters, () => {
        mcpConnectionLost = true;
      })
    : prepareBuiltInTool(setup.toolContext, {
        ...call,
        function: {
          ...call.function,
          name: isBuiltInTool(call.function.name, session.planMode)
            ? call.function.name
            : `${call.function.name} (unknown)`,
        },
      });
  const prepared = yield* Effect.result(prepare);
  if (Result.isFailure(prepared)) {
    const error = prepared.failure;
    if (error._tag === "ToolArgumentsError") {
      const names = setup.tools.map((tool) => tool.function.name).join(", ");
      return {
        text: `${error.detail} Send the call again with a correct name and correct arguments. The tools are: ${names}.`,
        malformed: true,
      };
    }
    yield* sendUpdate(host, session, {
      sessionUpdate: "tool_call_update",
      toolCallId,
      ...viewUpdate(failedToolView(call)),
      status: "failed",
      rawOutput: { content: error.detail },
    });
    return { text: error.detail, malformed: false };
  }
  const { view, asksPermission, run } = prepared.success;
  const shown = view.kind !== "think";
  const update = (fields: Omit<AcpSchema.ToolCallUpdate, "toolCallId">) =>
    shown
      ? sendUpdate(host, session, { sessionUpdate: "tool_call_update", toolCallId, ...fields })
      : Effect.void;
  if (shown) turn.openToolCallId = toolCallId;
  yield* update({ ...viewUpdate(view), status: asksPermission ? "pending" : "in_progress" });
  let result: ToolResult;
  if (asksPermission && !(yield* requestPermission(host, session, toolCallId, view))) {
    result = { text: "The user refused this action. It was not done.", failed: true };
  } else {
    if (asksPermission) yield* update({ status: "in_progress" });
    result = yield* run((rawOutput) => update({ status: "in_progress", rawOutput })).pipe(
      Effect.catchTags({
        ToolFailure: (error) => Effect.succeed({ text: error.detail, failed: true }),
      }),
    );
  }
  yield* update({
    status: result.failed ? "failed" : "completed",
    rawOutput: result.rawOutput ?? { content: result.text },
  });
  turn.openToolCallId = undefined;
  if (mcpConnectionLost && session.mcp !== undefined) {
    const { close } = session.mcp;
    session.mcp = undefined;
    yield* close;
  }
  return { text: result.text, malformed: false };
});

export const takeSteers = (session: AgentSession, turn: ActiveTurn): boolean => {
  const steers = turn.steers.splice(0);
  for (const text of steers) addRequest(session, turn, { role: "user", content: text });
  return steers.length > 0;
};

const askModel = Effect.fn("OllamaTurn.askModel")(function* (
  host: AgentHost,
  session: AgentSession,
  turn: ActiveTurn,
  setup: TurnSetup,
): Effect.fn.Return<OllamaChatReply, OllamaChatError, TurnEnv> {
  const answerId = yield* newId("answer");
  const thoughtId = yield* newId("thought");
  turn.partialReply = "";
  const messages = [setup.system, ...sentHistory(setup, session.messages)];
  const estimated = estimateTokens(messages, setup.tools);
  const reply = yield* streamOllamaChat(
    {
      baseUrl: host.config.baseUrl,
      model: session.model,
      messages,
      tools: setup.tools,
      numCtx: setup.numCtx,
    },
    (delta) => {
      if (delta.type === "content") turn.partialReply += delta.text;
      return sendUpdate(host, session, {
        sessionUpdate: delta.type === "content" ? "agent_message_chunk" : "agent_thought_chunk",
        messageId: delta.type === "content" ? answerId : thoughtId,
        content: { type: "text", text: delta.text },
      });
    },
  );
  turn.partialReply = "";
  if (reply.promptTokens !== undefined && reply.promptTokens >= estimated * 0.3) {
    session.tokenRatio = Math.min(3, Math.max(0.5, reply.promptTokens / estimated));
    yield* reportUsage(host, session, setup, reply.promptTokens + (reply.replyTokens ?? 0));
  }
  return reply;
});

const callKey = (call: OllamaToolCall, result: string): string =>
  JSON.stringify([call.function.name, call.function.arguments, result]);

const badReplyError = (model: string) =>
  new TurnError({
    detail: `The model ${model} sent tool calls that are not valid, also after a correction. Choose a model with better tool support, then send the message again.`,
  });

const runSteps = Effect.fn("OllamaTurn.runSteps")(function* (
  host: AgentHost,
  session: AgentSession,
  turn: ActiveTurn,
  setup: TurnSetup,
): Effect.fn.Return<void, TurnError, TurnEnv> {
  let badInARow = 0;
  let badInTurn = 0;
  let lengthStops = 0;
  let compactedAfterRefusal = false;
  let lastCall = "";
  let repeats = 0;
  const knownTool = (name: string) => setup.tools.some((tool) => tool.function.name === name);
  const noteBadReply = Effect.fnUntraced(function* (correction: string | undefined) {
    badInARow += 1;
    badInTurn += 1;
    if (badInARow >= MOST_BAD_REPLIES_IN_A_ROW || badInTurn >= MOST_BAD_REPLIES_IN_A_TURN) {
      return yield* badReplyError(session.model);
    }
    if (correction !== undefined) addMessage(session, { role: "user", content: correction });
    yield* save(host, session);
  });
  while (true) {
    takeSteers(session, turn);
    if (usedTokens(session, setup) > setup.limit) {
      yield* compact(host, session, setup, turn, { withSummary: false });
    }
    const asked = yield* askModel(host, session, turn, setup).pipe(Effect.result);
    if (Result.isFailure(asked)) {
      const error = asked.failure;
      turn.partialReply = "";
      if (isContextFullError(error)) {
        if (compactedAfterRefusal) return yield* contextFull(setup.numCtx);
        compactedAfterRefusal = true;
        yield* compact(host, session, setup, turn, { withSummary: true });
        continue;
      }
      if (isToolParseError(error)) {
        yield* noteBadReply(
          "Your last tool call was not valid JSON. Send the tool call again with correct arguments.",
        );
        continue;
      }
      return yield* describeChatError(session.model, error);
    }
    const reply = asked.success;
    addMessage(session, {
      role: "assistant",
      content: reply.content,
      ...(reply.thinking.length === 0 ? {} : { thinking: reply.thinking }),
      ...(reply.toolCalls.length === 0 ? {} : { tool_calls: reply.toolCalls }),
    });
    if (reply.toolCalls.length === 0) {
      if (reply.doneReason === "length") {
        lengthStops += 1;
        if (lengthStops > MOST_LENGTH_STOPS) return yield* contextFull(setup.numCtx);
        yield* compact(host, session, setup, turn, { withSummary: true });
        continue;
      }
      if (looksLikeToolCall(reply.content, knownTool)) {
        yield* noteBadReply(
          "Your last message has a tool call as text. Use the tool call function of the model, not text.",
        );
        continue;
      }
      if (reply.content.trim().length === 0) {
        yield* noteBadReply("Your last message was empty. Continue the work or give the answer.");
        continue;
      }
      yield* save(host, session);
      if (takeSteers(session, turn)) continue;
      turn.acceptsSteers = false;
      return;
    }
    let malformed = false;
    let planShown = false;
    for (const call of reply.toolCalls) {
      const finished = yield* runToolCall(host, session, turn, setup, call);
      malformed ||= finished.malformed;
      const key = callKey(call, finished.text);
      repeats = key === lastCall ? repeats + 1 : 1;
      lastCall = key;
      const note =
        repeats >= REPEATS_BEFORE_NOTE
          ? `\n[You did this same call ${repeats} times with the same result. Do something different.]`
          : "";
      addMessage(session, toolMessage(call, `${finished.text}${note}`));
      planShown ||= session.planMode && call.function.name === "present_plan" && !malformed;
      yield* save(host, session);
    }
    if (repeats >= REPEATS_BEFORE_STOP) {
      return yield* new TurnError({
        detail: `The model ${session.model} repeats the same tool call with the same result, so the work was stopped. Give more exact instructions, or choose another model.`,
      });
    }
    if (malformed) {
      yield* noteBadReply(undefined);
      continue;
    }
    badInARow = 0;
    if (planShown && !takeSteers(session, turn)) {
      turn.acceptsSteers = false;
      return;
    }
  }
});

export interface TurnRequest {
  readonly text: string;
  readonly images: ReadonlyArray<string>;
}

const isCompactRequest = (text: string): boolean => /^\/compact(?:\s|$)/.test(text.trim());

export const runTurn = Effect.fn("OllamaTurn.runTurn")(function* (
  host: AgentHost,
  session: AgentSession,
  turn: ActiveTurn,
  request: TurnRequest,
): Effect.fn.Return<void, TurnError, TurnEnv> {
  const compactOnly = isCompactRequest(request.text);
  if (compactOnly) {
    turn.acceptsSteers = false;
  } else {
    addRequest(session, turn, {
      role: "user",
      content: request.text,
      ...(request.images.length === 0 ? {} : { images: request.images }),
    });
    yield* save(host, session);
  }
  const details = yield* showOllamaModel(host.config.baseUrl, session.model).pipe(
    Effect.mapError((error) => describeChatError(session.model, error)),
  );
  if (!canDo(details, "tools"))
    return yield* new TurnError({ detail: noToolsMessage(session.model) });
  if (request.images.length > 0 && !canDo(details, "vision")) {
    session.messages = session.messages.map((message) =>
      turn.requests.includes(message) ? withoutImages(message) : message,
    );
    return yield* new TurnError({
      detail: `The model ${session.model} cannot read images. Remove the image, or choose a model that can read images.`,
    });
  }
  const setup = yield* setUpTurn(host, session, details);
  if (compactOnly) {
    yield* compact(host, session, setup, turn, { withSummary: true });
    return;
  }
  yield* runSteps(host, session, turn, setup);
});
