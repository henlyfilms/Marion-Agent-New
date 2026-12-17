import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { composedCustomModelId, customProviderOfModel } from "@marion/contracts/ipc";
import { type DynamicRecord, isDynamicRecord, isString } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { createMarionLogger, redactText } from "@marion/logging";
import { Cause, Effect, Exit, Option, Schema, Scope } from "effect";
import { type AcpHistoryPersistence, isDynamicToolNamespace } from "./acp-client";
import { prepareImageFile } from "./agent/image-fit";
import type { ImageFitter } from "./agent/image-reader";
import { TurnContext } from "./agent/turn-context";
import type { AgentClient, AgentProvider, DiagnosticOrigin } from "./agent-client";
import type { DynamicToolNamespace } from "./local-mcp-bridge";
import { beginOllamaUse } from "./ollama-activity";
import {
  discoverOllamaModels,
  OLLAMA_DISCOVERY_TIMEOUT_MS,
  type OllamaTarget,
  ollamaErrorDetail,
  ollamaHeaders,
  ollamaRootUrl,
} from "./ollama-http";
import { OLLAMA_STREAM_LIMITS, type OllamaStreamLimits, postOllamaStream } from "./ollama-stream";
import { type CustomProviderConfig, type CustomProviderSource, customProviderSecretValues } from "./opencode-config";
import { PendingServerRequests } from "./pending-server-requests";
import {
  type AppServerNotification,
  type AppServerRequest,
  type DynamicToolResult,
  getArray,
  getString,
  isRecord,
  type RequestId,
  type ResponseDecoder,
  type RpcError,
  type ThreadItem,
} from "./protocol";
import {
  type ProviderClientOperationError,
  providerFailure,
  providerSync,
  requiredString,
} from "./provider-client-effects";
import type { ProviderHistoryConsumer, ProviderHistoryFragment, ProviderHistoryRequest } from "./provider-history";

export interface OllamaClientOptions {
  readonly endpoints: CustomProviderSource;
  readonly requestTimeoutMs?: number;
  readonly discoveryTimeoutMs?: number;
  readonly history?: AcpHistoryPersistence | undefined;
  readonly profileGeneration?: boolean;
  readonly fitImage?: ImageFitter | null;
  readonly keepAlive?: string | number;
  readonly streamLimits?: Partial<OllamaStreamLimits>;
}

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  diagnostic: [message: string, origin?: DiagnosticOrigin];
  exit: [error: Error];
}

interface OllamaToolCall {
  id?: string;
  function: { name: string; arguments: unknown };
}

interface OllamaMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: string[];
  tool_calls?: OllamaToolCall[];
  tool_name?: string;
}

interface OllamaTool {
  type: "function";
  function: { name: string; description: string; parameters: unknown };
}

interface ToolTarget {
  readonly namespace: string;
  readonly tool: string;
}

interface OllamaToolSet {
  readonly tools: OllamaTool[];
  readonly targets: ReadonlyMap<string, ToolTarget>;
}

interface OllamaInput {
  readonly clientId: string | null;
  readonly text: string;
  readonly message: OllamaMessage;
}

interface OllamaTurn {
  readonly id: string;
  readonly controller: AbortController;
  readonly steers: OllamaInput[];
  stopped: boolean;
  closed: boolean;
}

interface OllamaThread {
  readonly id: string;
  instructions: string;
  readonly messages: OllamaMessage[];
  turn: OllamaTurn | null;
  model: string | null;
  tools: OllamaToolSet;
}

interface ResolvedModel {
  readonly endpoint: CustomProviderConfig;
  readonly modelId: string;
}

const OllamaChunk = Schema.Struct({
  message: Schema.optional(
    Schema.Struct({
      content: Schema.optional(Schema.String),
      thinking: Schema.optional(Schema.String),
      tool_calls: Schema.optional(
        Schema.Array(
          Schema.Struct({
            id: Schema.optional(Schema.String),
            function: Schema.Struct({ name: Schema.String, arguments: Schema.optional(Schema.Unknown) }),
          }),
        ),
      ),
    }),
  ),
  done: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
  prompt_eval_count: Schema.optional(Schema.Number),
  eval_count: Schema.optional(Schema.Number),
});
type OllamaChunk = typeof OllamaChunk.Type;

class OllamaTurnFailure extends Schema.TaggedError<OllamaTurnFailure>()("OllamaTurnFailure", {
  message: Schema.String,
  causeCode: Schema.optional(Schema.Literal("stalled")),
}) {}

class OllamaToolsUnsupported extends Schema.TaggedError<OllamaToolsUnsupported>()("OllamaToolsUnsupported", {}) {}

const MODEL_MISSING = /\bmodel\b.{0,200}\bnot found\b|\bpull\b.{0,40}\bfirst\b/iu;

const TOOLS_UNSUPPORTED = /\bdoes not support tools\b/iu;

const MAX_TOOL_ROUNDS = 32;
const DEFAULT_KEEP_ALIVE = "90s";
const TOOLLESS_RECHECK_MS = 60 * 60_000;

const logger = createMarionLogger("ollama-client");

const CHARACTERS_PER_TOKEN = 4;
const TOOL_OUTPUT_KEPT_TURNS = 3;
const TOOL_OUTPUT_PRUNE_BATCH_CHARACTERS = 32_000;
const TOOL_OUTPUT_EXCERPT_CHARACTERS = 600;
const OLLAMA_CONTEXT_READ_TIMEOUT_MS = 2_000;

const OllamaRunningModels = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      model: Schema.optional(Schema.String),
      context_length: Schema.optional(Schema.Number),
    }),
  ),
});

const NO_TOOLS: OllamaToolSet = { tools: [], targets: new Map() };

export class OllamaAgentClient extends EventEmitter<ClientEvents> implements AgentClient {
  readonly provider: AgentProvider = "ollama";
  readonly contextCompaction = "handoff";
  readonly turnContext = true;
  readonly imageInput = (): boolean => true;
  readonly #options: OllamaClientOptions;
  readonly #threads = new Map<string, OllamaThread>();
  readonly #turnContext = new TurnContext();
  readonly #toolless = new Map<string, number>();
  readonly #unknownWindows = new Set<string>();
  readonly #requests = new PendingServerRequests((request) => this.emit("request", request));
  #scope = Scope.makeUnsafe();
  #running = false;

  constructor(options: OllamaClientOptions) {
    super();
    this.#options = options;
  }

  get running(): boolean {
    return this.#running;
  }

  start(): void {
    if (this.#scope.state._tag === "Closed") this.#scope = Scope.makeUnsafe();
    this.#running = true;
  }

  canReleaseProcess = (): boolean => [...this.#threads.values()].every((thread) => !thread.turn);

  runsTurn(externalThreadId: string, turnId: string): boolean {
    return this.#threads.get(externalThreadId)?.turn?.id === turnId;
  }

  notify(): void {}
  respond(id: RequestId, result: unknown): void {
    this.#requests.resolve(id, result);
  }
  respondError(id: RequestId, error: RpcError): void {
    this.#requests.reject(id, error);
  }

  readonly stop = Effect.fn("OllamaAgentClient.stop")(function* (this: OllamaAgentClient) {
    this.#running = false;
    for (const thread of this.#threads.values()) {
      if (!thread.turn) continue;
      thread.turn.stopped = true;
      thread.turn.controller.abort();
    }
    this.#requests.rejectAll(sourceText("error.provider.ollamaStopped"));
    yield* Scope.close(this.#scope, Exit.void);
    this.#threads.clear();
  });

  readonly releaseThread = Effect.fn("OllamaAgentClient.releaseThread")(function* (
    this: OllamaAgentClient,
    id: string,
  ) {
    const thread = this.#threads.get(id);
    if (thread?.turn) return yield* providerFailure(new Error(sourceText("error.provider.ollamaBusy")));
    this.#threads.delete(id);
    this.#turnContext.forget(id);
  });

  readonly request = Effect.fn("OllamaAgentClient.request")(function* <T>(
    this: OllamaAgentClient,
    method: string,
    params: unknown,
    decoder: ResponseDecoder<T>,
    _timeoutMs?: number,
  ): Effect.fn.Return<T, ProviderClientOperationError> {
    if (!this.#running) return yield* providerFailure(new Error(sourceText("error.provider.ollamaStopped")));
    const response = yield* this.#dispatch(method, params);
    return yield* providerSync(() => decoder(response));
  });

  readonly #dispatch = Effect.fn("OllamaAgentClient.dispatch")(function* (
    this: OllamaAgentClient,
    method: string,
    params: unknown,
  ): Effect.fn.Return<unknown, ProviderClientOperationError> {
    switch (method) {
      case "initialize":
        return {};
      case "account/read":
        return {
          account: (yield* this.#hasServer()) ? { type: "ollama", email: null } : null,
          requiresOpenaiAuth: false,
        };
      case "account/rateLimits/read":
        return { rateLimits: null, rateLimitsByLimitId: null };
      case "plugin/list":
        return { marketplaces: [] };
      case "model/list":
        return { data: yield* this.#listModels() };
      case "thread/start":
      case "thread/resume":
        return yield* this.#openThread(params, method === "thread/resume");
      case "thread/read":
        return yield* this.#readThread(params);
      case "turn/start":
        return yield* this.#startTurn(params);
      case "turn/steer":
        return yield* this.#steerTurn(params);
      case "turn/interrupt": {
        const thread = this.#threads.get(getString(params, "threadId") ?? "");
        if (thread?.turn) {
          thread.turn.stopped = true;
          thread.turn.controller.abort();
        }
        return {};
      }
      default:
        return yield* providerFailure(new Error(sourceText("error.provider.ollamaMethodUnsupported", { method })));
    }
  });

  readonly #hasServer = Effect.fn("OllamaAgentClient.hasServer")(function* (this: OllamaAgentClient) {
    const endpoints = this.#options.endpoints();
    if (endpoints.some((endpoint) => !endpoint.automatic)) return true;
    const found = yield* Effect.forEach(endpoints, (endpoint) => this.#discover(endpoint), {
      concurrency: "unbounded",
    });
    return found.some((discovery) => discovery.online);
  });

  #discover(endpoint: CustomProviderConfig) {
    return discoverOllamaModels(targetOf(endpoint), this.#options.discoveryTimeoutMs ?? OLLAMA_DISCOVERY_TIMEOUT_MS);
  }

  readonly #listModels = Effect.fn("OllamaAgentClient.listModels")(function* (this: OllamaAgentClient) {
    yield* Effect.forEach(this.#options.endpoints(), (endpoint) => this.#discover(endpoint), {
      concurrency: "unbounded",
      discard: true,
    });
    return this.#options.endpoints().flatMap((endpoint) =>
      endpoint.models.map((model) => ({
        model: composedCustomModelId(endpoint.id, model.id),
        displayName: `${endpoint.name}/${model.name}`,
        defaultReasoningEffort: "none",
        supportedReasoningEfforts: [],
        reasoningEffortConfigurable: false,
      })),
    );
  });

  readonly #openThread = Effect.fn("OllamaAgentClient.openThread")(function* (
    this: OllamaAgentClient,
    params: unknown,
    resume: boolean,
  ) {
    const requested = resume ? yield* providerSync(() => requiredString(params, "threadId")) : null;
    const id = requested ?? randomUUID();
    const instructions = getString(params, "developerInstructions") ?? "";
    const tools = this.#options.profileGeneration
      ? NO_TOOLS
      : ollamaToolSet(getArray(params, "dynamicTools").filter(isDynamicToolNamespace));
    const known = this.#threads.get(id);
    if (known) {
      known.instructions = instructions || known.instructions;
      if (tools.tools.length > 0) known.tools = tools;
      this.#turnContext.set(id, params, true);
      return { thread: { id } };
    }
    const messages = requested ? yield* this.#savedMessages(requested) : [];
    this.#threads.set(id, { id, instructions, messages, turn: null, model: getString(params, "model"), tools });
    this.#turnContext.set(id, params, resume);
    return { thread: { id } };
  });

  readonly #savedMessages = Effect.fn("OllamaAgentClient.savedMessages")(function* (
    this: OllamaAgentClient,
    threadId: string,
  ) {
    const turns = yield* this.#savedTurns(threadId).pipe(Effect.catch(() => Effect.succeed([])));
    return turns.flatMap(({ status, items }) =>
      status === "failed" && !items.some((item) => item.type === "dynamicToolCall") ? [] : historyMessages(items),
    );
  });

  readonly #savedTurns = Effect.fn("OllamaAgentClient.savedTurns")(function* (
    this: OllamaAgentClient,
    threadId: string,
  ) {
    const turns = new Map<string, { id: string; status?: string; items: ThreadItem[] }>();
    yield* this.readHistory({ threadId, items: "full" }, (fragment) =>
      Effect.sync(() => {
        const turn = turns.get(fragment.turnId) ?? {
          id: fragment.turnId,
          ...(fragment.status ? { status: fragment.status } : {}),
          items: [],
        };
        turn.items.push(...fragment.items);
        turns.set(fragment.turnId, turn);
        return true;
      }),
    );
    return [...turns.values()].reverse();
  });

  readonly readHistory = Effect.fn("OllamaAgentClient.readHistory")(function* (
    this: OllamaAgentClient,
    request: ProviderHistoryRequest,
    consume: ProviderHistoryConsumer,
  ) {
    const read = this.#options.history?.read;
    if (read) yield* read(request, consume);
  });

  readonly #readThread = Effect.fn("OllamaAgentClient.readThread")(function* (
    this: OllamaAgentClient,
    params: unknown,
  ) {
    const id = yield* providerSync(() => requiredString(params, "threadId"));
    const turns = isRecord(params) && params.includeTurns === true ? yield* this.#savedTurns(id) : [];
    return { thread: { id, turns } };
  });

  readonly #startTurn = Effect.fn("OllamaAgentClient.startTurn")(function* (this: OllamaAgentClient, params: unknown) {
    const threadId = yield* providerSync(() => requiredString(params, "threadId"));
    const thread = this.#threads.get(threadId);
    if (!thread) return yield* providerFailure(new Error(sourceText("error.provider.ollamaUnknownSession")));
    if (thread.turn) return yield* providerFailure(new Error(sourceText("error.provider.ollamaBusy")));
    const model = getString(params, "model") ?? thread.model;
    const resolved = model ? this.#resolveModel(model) : null;
    if (!model || !resolved)
      return yield* providerFailure(new Error(sourceText("error.provider.ollamaNoEndpoint", { model: model ?? "" })));
    thread.model = model;
    const prompt = yield* userPrompt(params, this.#options.fitImage);
    const context = this.#turnContext.take(thread.id, prompt.text.startsWith("/"));
    const user = ollamaInput(params, prompt, context);
    const turn: OllamaTurn = {
      id: randomUUID(),
      controller: new AbortController(),
      steers: [],
      stopped: false,
      closed: false,
    };
    thread.turn = turn;
    this.#notify(thread, "turn/started", { turn: { id: turn.id, status: "inProgress" } });
    for (const problem of prompt.problems) this.#notify(thread, "warning", { message: problem });
    yield* Effect.acquireUseRelease(
      Effect.sync(() => beginOllamaUse()),
      () => this.#runTurn(thread, turn, resolved, user),
      (endUse) => Effect.sync(endUse),
    ).pipe(Effect.forkIn(this.#scope));
    return { turn: { id: turn.id, status: "inProgress" } };
  });

  readonly #steerTurn = Effect.fn("OllamaAgentClient.steerTurn")(function* (this: OllamaAgentClient, params: unknown) {
    const thread = this.#threads.get(yield* providerSync(() => requiredString(params, "threadId")));
    const turn = thread?.turn;
    const changed = () => providerFailure(new Error(sourceText("error.backend.steerTurnChanged")));
    if (!thread || !turn || turn.id !== getString(params, "expectedTurnId")) return yield* changed();
    const prompt = yield* userPrompt(params, this.#options.fitImage);
    if (turn.closed || turn.stopped) return yield* changed();
    turn.steers.push(ollamaInput(params, prompt, []));
    for (const problem of prompt.problems) this.#notify(thread, "warning", { message: problem });
    return { turnId: turn.id };
  });

  #resolveModel(model: string): ResolvedModel | null {
    const endpoint = customProviderOfModel(model, this.#options.endpoints());
    if (!endpoint) return null;
    const saved = endpoint.models.find((entry) => composedCustomModelId(endpoint.id, entry.id) === model);
    return { endpoint, modelId: saved?.id ?? model.slice(endpoint.id.length + 1) };
  }

  readonly #runTurn = Effect.fn("OllamaAgentClient.runTurn")(function* (
    this: OllamaAgentClient,
    thread: OllamaThread,
    turn: OllamaTurn,
    resolved: ResolvedModel,
    user: OllamaInput,
  ) {
    const startedAt = Date.now();
    const stream = {
      keepAlive: this.#options.keepAlive ?? DEFAULT_KEEP_ALIVE,
      limits: {
        ...OLLAMA_STREAM_LIMITS,
        connectMs: this.#options.requestTimeoutMs ?? OLLAMA_STREAM_LIMITS.connectMs,
        ...this.#options.streamLimits,
      },
    };
    const usage = { input: 0, output: 0, counted: false, context: 0 };
    const pruned = pruneStaleToolOutputs(thread.messages);
    if (pruned > 0)
      logger.info("Shortened old tool outputs in an Ollama session.", {
        characters: pruned,
        turns: TOOL_OUTPUT_KEPT_TURNS,
      });
    const exchange: OllamaMessage[] = [];
    const items: ThreadItem[] = [userItem(user, `${turn.id}:user`)];
    let savedItems = 0;
    const save = (status: string, complete: boolean) => {
      const append = this.#options.history?.append;
      if (!append || this.#options.profileGeneration) return Effect.void;
      const fragment: ProviderHistoryFragment = {
        turnId: turn.id,
        startedAt,
        status,
        items: items.slice(savedItems),
        complete,
      };
      savedItems = items.length;
      return append(thread.id, fragment).pipe(
        Effect.catch((failure) =>
          Effect.sync(() => logger.warn("Could not save the history of an Ollama turn.", { error: failure.cause })),
        ),
      );
    };
    const modelKey = composedCustomModelId(resolved.endpoint.id, resolved.modelId);
    const toollessSince = this.#toolless.get(modelKey);
    let tools =
      toollessSince !== undefined && stream.limits.now() - toollessSince < TOOLLESS_RECHECK_MS
        ? NO_TOOLS
        : thread.tools;
    let toolRounds = 0;
    let text = "";
    let outcome: Exit.Exit<void, OllamaTurnFailure | OllamaToolsUnsupported> = Exit.void;
    for (let round = 0; !turn.stopped; round++) {
      for (const steer of turn.steers.splice(0)) {
        exchange.push(steer.message);
        items.push(userItem(steer, `${turn.id}:user:${round}:${items.length}`));
        toolRounds = 0;
      }
      const messages: OllamaMessage[] = [
        ...(thread.instructions ? [{ role: "system" as const, content: thread.instructions }] : []),
        ...thread.messages,
        user.message,
        ...exchange,
      ];
      const itemId = `${turn.id}:message:${round}`;
      const reasoningId = `${turn.id}:reasoning:${round}`;
      const calls: OllamaToolCall[] = [];
      let thinking = "";
      text = "";
      outcome = yield* Effect.exit(
        streamChat(resolved, messages, tools.tools, turn.controller.signal, stream, (chunk) => {
          if (chunk.done && chunk.prompt_eval_count !== undefined && chunk.eval_count !== undefined)
            usage.context = chunk.prompt_eval_count + chunk.eval_count;
          const thinkingDelta = chunk.message?.thinking ?? "";
          if (thinkingDelta) {
            if (!thinking)
              this.#notify(thread, "item/started", { item: { id: reasoningId, type: "reasoning", text: "" } });
            thinking += thinkingDelta;
            this.#notify(thread, "item/reasoning/summaryTextDelta", {
              itemId: reasoningId,
              delta: this.#redact(thinkingDelta),
              summaryIndex: 0,
            });
          }
          const delta = chunk.message?.content ?? "";
          if (delta) {
            if (!text) this.#notify(thread, "item/started", { item: { id: itemId, type: "agentMessage", text: "" } });
            text += delta;
            this.#notify(thread, "item/agentMessage/delta", { itemId, delta: this.#redact(delta) });
          }
          for (const call of chunk.message?.tool_calls ?? [])
            calls.push({
              ...(call.id ? { id: call.id } : {}),
              function: { name: call.function.name, arguments: call.function.arguments ?? {} },
            });
          if (chunk.done && chunk.prompt_eval_count !== undefined && chunk.eval_count !== undefined) {
            usage.input += chunk.prompt_eval_count;
            usage.output += chunk.eval_count;
            usage.counted = true;
          }
        }),
      );
      if (thinking) {
        const reasoning: ThreadItem = {
          id: reasoningId,
          type: "reasoning",
          text: this.#redact(thinking),
          status: "completed",
        };
        this.#notify(thread, "item/completed", { item: reasoning });
      }
      if (Exit.isFailure(outcome) && tools.tools.length > 0 && toolsUnsupported(outcome.cause) && !turn.stopped) {
        tools = NO_TOOLS;
        this.#toolless.set(modelKey, stream.limits.now());
        if (toollessSince === undefined)
          this.#notify(thread, "warning", {
            message: sourceText("error.provider.ollamaToolsUnsupported", { model: resolved.modelId }),
          });
        round--;
        continue;
      }
      const steered = turn.steers.length > 0 && !turn.stopped && Exit.isSuccess(outcome);
      const answer: ThreadItem = {
        id: itemId,
        type: "agentMessage",
        text: this.#redact(text),
        phase: calls.length > 0 || steered ? "commentary" : "final_answer",
      };
      if (text) {
        this.#notify(thread, "item/completed", { item: answer });
        items.push(answer);
      }
      if (steered && calls.length === 0) {
        if (text) exchange.push({ role: "assistant", content: text });
        text = "";
        continue;
      }
      if (Exit.isFailure(outcome) || calls.length === 0 || turn.stopped) break;
      const results: OllamaMessage[] = [];
      for (const [index, call] of calls.entries()) {
        if (turn.stopped) break;
        const result = yield* this.#runTool(thread, turn, tools, call, round, index);
        items.push(result.item);
        results.push(result.message);
      }
      if (turn.stopped) break;
      exchange.push({ role: "assistant", content: text, tool_calls: calls }, ...results);
      text = "";
      yield* save("inProgress", false);
      toolRounds += 1;
      if (toolRounds < MAX_TOOL_ROUNDS || turn.steers.length > 0) continue;
      outcome = Exit.fail(
        new OllamaTurnFailure({
          message: sourceText("error.provider.ollamaToolRounds", { count: String(MAX_TOOL_ROUNDS) }),
        }),
      );
      break;
    }
    turn.closed = true;
    const status = turn.stopped ? "interrupted" : Exit.isSuccess(outcome) ? "completed" : "failed";
    if (status === "completed" || exchange.length > 0 || (status === "interrupted" && text)) {
      thread.messages.push(
        { role: "user", content: user.message.content },
        ...exchange,
        ...(text ? [{ role: "assistant" as const, content: text }] : []),
      );
    }
    if (status === "failed") {
      this.#turnContext.resend(thread.id);
      const failure = Exit.isFailure(outcome) ? turnFailure(outcome.cause, resolved) : null;
      if (failure?.message)
        this.#notify(thread, "error", {
          error: { message: this.#redact(failure.message) },
          ...(failure.causeCode ? { causeCode: failure.causeCode } : {}),
          willRetry: false,
        });
    }
    if (!this.#options.profileGeneration) yield* this.#reportContext(thread, resolved, usage.context);
    if (usage.counted)
      this.#notify(thread, "marion/usage", {
        usage: { inputTokens: usage.input, outputTokens: usage.output, cachedReadTokens: 0, cachedWriteTokens: 0 },
      });
    yield* save(status, true);
    if (thread.turn === turn) thread.turn = null;
    const unreadSteers = turn.stopped ? [] : turn.steers.flatMap((steer) => steer.clientId ?? []);
    this.#notify(thread, "turn/completed", {
      turn: { id: turn.id, status, ...(unreadSteers.length > 0 ? { unreadSteers } : {}) },
    });
  });

  readonly #runTool = Effect.fn("OllamaAgentClient.runTool")(function* (
    this: OllamaAgentClient,
    thread: OllamaThread,
    turn: OllamaTurn,
    tools: OllamaToolSet,
    call: OllamaToolCall,
    round: number,
    index: number,
  ) {
    const callId = `${turn.id}:tool:${round}:${index}`;
    const name = call.function.name;
    const target = tools.targets.get(name);
    const args = toolArguments(call.function.arguments);
    const started = {
      id: callId,
      type: "dynamicToolCall",
      namespace: target?.namespace ?? null,
      tool: target?.tool ?? name,
      arguments: args,
      status: "inProgress",
    };
    this.#notify(thread, "item/started", { item: started });
    const answered = target
      ? yield* Effect.result(
          this.#requests.call(
            "item/tool/call",
            {
              threadId: thread.id,
              turnId: turn.id,
              callId,
              namespace: target.namespace,
              tool: target.tool,
              arguments: args,
            },
            turn.controller.signal,
          ),
        )
      : null;
    const result: DynamicToolResult =
      answered === null
        ? textResult(sourceText("error.provider.ollamaToolUnknown", { tool: name }), false)
        : answered._tag === "Failure"
          ? textResult(this.#redact(operationText(answered.failure)), false)
          : isToolResult(answered.success)
            ? answered.success
            : textResult(sourceText("error.provider.piToolInvalid"), false);
    const content = result.contentItems.flatMap((entry) => (entry.type === "inputText" ? [entry.text] : [])).join("\n");
    const images = result.contentItems.flatMap((entry) =>
      entry.type === "inputImage" ? (dataUrlBase64(entry.imageUrl) ?? []) : [],
    );
    const item: ThreadItem = {
      ...started,
      modelTool: name,
      modelRound: round,
      status: result.success ? "completed" : "failed",
      success: result.success,
      contentItems: [{ type: "inputText", text: this.#redact(content) }],
    };
    this.#notify(thread, "item/completed", { item });
    const message: OllamaMessage = {
      role: "tool",
      content,
      tool_name: name,
      ...(images.length > 0 ? { images } : {}),
    };
    return { item, message };
  });

  readonly #reportContext = Effect.fn("OllamaAgentClient.reportContext")(function* (
    this: OllamaAgentClient,
    thread: OllamaThread,
    resolved: ResolvedModel,
    measuredTokens: number,
  ) {
    const configured = configuredContextWindow(resolved);
    const window =
      configured ??
      (yield* loadedContextLength(resolved).pipe(
        Effect.catch((failure) =>
          Effect.sync(() => {
            logger.warn("Could not read the context length of a loaded Ollama model.", { error: failure.cause });
            return null;
          }),
        ),
      ));
    const key = composedCustomModelId(resolved.endpoint.id, resolved.modelId);
    if (window === null) {
      if (!this.#unknownWindows.has(key)) {
        this.#unknownWindows.add(key);
        logger.info("An Ollama model has no known context window, so its context usage is not reported.", {
          model: resolved.modelId,
        });
      }
      return;
    }
    const estimatedTokens = Math.ceil(messagesCharacters(thread) / CHARACTERS_PER_TOKEN);
    const estimated = estimatedTokens > measuredTokens;
    this.#notify(thread, "thread/tokenUsage/updated", {
      tokenUsage: {
        last: { totalTokens: Math.min(window, Math.max(measuredTokens, estimatedTokens)) },
        modelContextWindow: window,
        ...(estimated ? { estimated: true } : {}),
      },
    });
  });

  #redact(text: string): string {
    const secrets = customProviderSecretValues(this.#options.endpoints());
    let redacted = redactText(text);
    for (const secret of secrets) if (secret.length >= 4) redacted = redacted.split(secret).join("[redacted]");
    return redacted;
  }

  #notify(thread: OllamaThread, method: string, params: DynamicRecord): void {
    this.emit("notification", {
      method,
      params: { threadId: thread.id, ...(thread.turn ? { turnId: thread.turn.id } : {}), ...params },
    });
  }
}

function configuredContextWindow(resolved: ResolvedModel): number | null {
  const window = resolved.endpoint.models.find((model) => model.id === resolved.modelId)?.contextWindow;
  return window !== undefined && Number.isSafeInteger(window) && window > 0 ? window : null;
}

function contextOptions(resolved: ResolvedModel): { options?: { num_ctx: number } } {
  const window = configuredContextWindow(resolved);
  return window === null ? {} : { options: { num_ctx: window } };
}

class OllamaContextReadFailed extends Schema.TaggedError<OllamaContextReadFailed>()("OllamaContextReadFailed", {
  cause: Schema.Defect(),
}) {}

const loadedContextLength = Effect.fn("OllamaAgentClient.loadedContextLength")(function* (resolved: ResolvedModel) {
  const root = ollamaRootUrl(resolved.endpoint.baseUrl);
  const body = yield* Effect.tryPromise({
    try: async (): Promise<unknown> => {
      const response = await fetch(`${root}/api/ps`, {
        headers: ollamaHeaders(targetOf(resolved.endpoint), true),
        redirect: "manual",
        signal: AbortSignal.timeout(OLLAMA_CONTEXT_READ_TIMEOUT_MS),
      });
      if (!response.ok) throw new Error(`Ollama answered ${String(response.status)} for the loaded models.`);
      return response.json();
    },
    catch: (cause) => new OllamaContextReadFailed({ cause }),
  });
  const decoded = Schema.decodeUnknownOption(OllamaRunningModels)(body);
  if (Option.isNone(decoded)) return null;
  const loaded = decoded.value.models.find(
    (model) => model.name === resolved.modelId || model.model === resolved.modelId,
  );
  const length = loaded?.context_length;
  return length !== undefined && Number.isSafeInteger(length) && length > 0 ? length : null;
});

function messagesCharacters(thread: OllamaThread): number {
  let characters = thread.instructions.length;
  for (const message of thread.messages) {
    characters += message.content.length;
    for (const call of message.tool_calls ?? []) characters += JSON.stringify(call.function).length;
  }
  return characters;
}

function shortenedToolOutput(content: string): string {
  const half = Math.floor(TOOL_OUTPUT_EXCERPT_CHARACTERS / 2);
  return `${content.slice(0, half)}\n[Marion Agent shortened this old tool output: ${String(content.length)} characters. Run the tool again if you need it.]\n${content.slice(-half)}`;
}

function pruneStaleToolOutputs(messages: OllamaMessage[]): number {
  const turnStarts = messages.flatMap((message, index) => (message.role === "user" ? [index] : []));
  const boundary = turnStarts.at(-TOOL_OUTPUT_KEPT_TURNS);
  if (boundary === undefined) return 0;
  const stale: number[] = [];
  let characters = 0;
  for (let index = 0; index < boundary; index++) {
    const message = messages[index];
    if (message?.role !== "tool" || message.content.length <= TOOL_OUTPUT_EXCERPT_CHARACTERS * 2) continue;
    stale.push(index);
    characters += message.content.length;
  }
  if (characters < TOOL_OUTPUT_PRUNE_BATCH_CHARACTERS) return 0;
  for (const index of stale) {
    const message = messages[index];
    if (!message) continue;
    const { images: _images, ...rest } = message;
    messages[index] = { ...rest, content: shortenedToolOutput(message.content) };
  }
  return characters;
}

function targetOf(endpoint: CustomProviderConfig): OllamaTarget {
  return { id: endpoint.id, baseUrl: endpoint.baseUrl, apiKey: endpoint.apiKey, headers: endpoint.headers };
}

function userItem(input: OllamaInput, id: string): ThreadItem {
  return {
    id,
    type: "userMessage",
    ...(input.clientId ? { clientId: input.clientId } : {}),
    content: [{ type: "text", text: input.text }],
  };
}

function ollamaInput(
  params: unknown,
  prompt: { readonly text: string; readonly images: string[] },
  context: readonly string[],
): OllamaInput {
  return {
    clientId: getString(params, "clientUserMessageId"),
    text: prompt.text,
    message: {
      role: "user",
      content: [...context, prompt.text].filter((part) => part.length > 0).join("\n\n"),
      ...(prompt.images.length > 0 ? { images: prompt.images } : {}),
    },
  };
}

function itemText(parts: ThreadItem["content"]): string {
  return (parts ?? []).flatMap((part) => (isString(part.text) ? [part.text] : [])).join("\n");
}

function historyMessages(items: readonly ThreadItem[]): OllamaMessage[] {
  const messages: OllamaMessage[] = [];
  let caller: { message: OllamaMessage; calls: OllamaToolCall[]; round: unknown } | null = null;
  for (const item of items) {
    if (item.type === "userMessage") {
      const text = itemText(item.content);
      if (text) messages.push({ role: "user", content: text });
      caller = null;
    } else if (item.type === "agentMessage" && isString(item.text) && item.text) {
      const message: OllamaMessage = { role: "assistant", content: item.text };
      messages.push(message);
      caller = { message, calls: [], round: null };
    } else if (item.type === "dynamicToolCall") {
      const name = getString(item, "modelTool") ?? getString(item, "tool");
      if (!name) continue;
      if (!caller || (caller.round !== null && caller.round !== item.modelRound)) {
        const message: OllamaMessage = { role: "assistant", content: "" };
        messages.push(message);
        caller = { message, calls: [], round: null };
      }
      caller.round = item.modelRound ?? null;
      caller.calls.push({ function: { name, arguments: toolArguments(item.arguments) } });
      caller.message.tool_calls = caller.calls;
      const output = getArray(item, "contentItems").flatMap((part) => getString(part, "text") ?? []);
      messages.push({ role: "tool", content: output.join("\n"), tool_name: name });
    }
  }
  return messages;
}

const userPrompt = Effect.fn("OllamaAgentClient.userPrompt")(function* (
  params: unknown,
  fitImage: ImageFitter | null | undefined,
) {
  const texts: string[] = [];
  const images: string[] = [];
  const problems: string[] = [];
  for (const item of getArray(params, "input")) {
    if (!isRecord(item)) continue;
    if (item.type === "text" && isString(item.text)) texts.push(item.text);
    if (item.type === "mention" && isString(item.path)) texts.push(`Attached local file: ${item.path}`);
    if (item.type === "localImage" && isString(item.path)) {
      const prepared = yield* prepareImageFile(item.path, "ollama", fitImage);
      if (prepared.kind === "image") images.push(prepared.image.base64);
      else {
        problems.push(prepared.message);
        texts.push(prepared.message);
      }
    }
  }
  const text = texts.join("\n\n");
  if (!text && images.length === 0)
    return yield* providerFailure(new Error(sourceText("error.provider.ollamaEmptyInput")));
  return { text, images, problems };
});

function ollamaToolSet(namespaces: readonly DynamicToolNamespace[]): OllamaToolSet {
  const seen = new Map<string, number>();
  for (const namespace of namespaces)
    for (const tool of namespace.tools) seen.set(tool.name, (seen.get(tool.name) ?? 0) + 1);
  const tools: OllamaTool[] = [];
  const targets = new Map<string, ToolTarget>();
  for (const namespace of namespaces)
    for (const tool of namespace.tools) {
      const plain = (seen.get(tool.name) ?? 0) > 1 ? `${namespace.name}_${tool.name}` : tool.name;
      const name = plain.replace(/[^A-Za-z0-9_-]/gu, "_").slice(0, 64);
      if (targets.has(name)) continue;
      targets.set(name, { namespace: namespace.name, tool: tool.name });
      tools.push({
        type: "function",
        function: { name, description: tool.description ?? "", parameters: tool.inputSchema },
      });
    }
  return { tools, targets };
}

function toolArguments(value: unknown): DynamicRecord {
  if (isDynamicRecord(value)) return value;
  if (!isString(value)) return {};
  try {
    const parsed = JSON.parse(value);
    return isDynamicRecord(parsed) ? parsed : { input: value };
  } catch {
    return { input: value };
  }
}

function textResult(text: string, success: boolean): DynamicToolResult {
  return { contentItems: [{ type: "inputText", text }], success };
}

function operationText(error: ProviderClientOperationError): string {
  return error.cause instanceof Error ? error.cause.message : String(error.cause);
}

function dataUrlBase64(url: string): string | null {
  const match = /^data:image\/[a-z0-9.+-]+;base64,(.+)$/iu.exec(url);
  return match?.[1] ?? null;
}

function isToolResult(value: unknown): value is DynamicToolResult {
  return (
    isRecord(value) &&
    typeof value.success === "boolean" &&
    Array.isArray(value.contentItems) &&
    value.contentItems.every(
      (item) =>
        isRecord(item) &&
        ((item.type === "inputText" && isString(item.text)) || (item.type === "inputImage" && isString(item.imageUrl))),
    )
  );
}

function toolsUnsupported(cause: Cause.Cause<OllamaTurnFailure | OllamaToolsUnsupported>): boolean {
  return Option.getOrNull(Cause.findErrorOption(cause)) instanceof OllamaToolsUnsupported;
}

const streamChat = Effect.fn("OllamaAgentClient.streamChat")(function* (
  resolved: ResolvedModel,
  messages: readonly OllamaMessage[],
  tools: readonly OllamaTool[],
  signal: AbortSignal,
  stream: { readonly keepAlive: string | number; readonly limits: OllamaStreamLimits },
  onChunk: (chunk: OllamaChunk) => void,
) {
  const root = ollamaRootUrl(resolved.endpoint.baseUrl);
  const model = resolved.modelId;
  const unreadable = (line: string) =>
    new OllamaTurnFailure({
      message: sourceText("error.provider.ollamaRequestFailed", { model, detail: line.slice(0, 200) }),
    });
  const refused = (status: number, detail: string) =>
    tools.length > 0 && TOOLS_UNSUPPORTED.test(detail)
      ? Effect.fail(new OllamaToolsUnsupported())
      : Effect.fail(
          new OllamaTurnFailure({
            message:
              status === 404 || MODEL_MISSING.test(detail)
                ? sourceText("error.provider.ollamaModelMissing", { model })
                : sourceText("error.provider.ollamaRequestFailed", { model, detail }),
          }),
        );
  yield* postOllamaStream(
    {
      url: `${root}/api/chat`,
      headers: ollamaHeaders(targetOf(resolved.endpoint), true),
      body: JSON.stringify({
        model,
        messages,
        stream: true,
        keep_alive: stream.keepAlive,
        ...contextOptions(resolved),
        ...(tools.length > 0 ? { tools } : {}),
      }),
      signal,
    },
    stream.limits,
    {
      refused: (status, text) => refused(status, ollamaErrorDetail(text)),
      line: Effect.fn("OllamaAgentClient.readLine")(function* (line: string) {
        if (!line.trim()) return;
        const value = yield* Effect.try({ try: (): unknown => JSON.parse(line), catch: () => unreadable(line) });
        const chunk = yield* Schema.decodeUnknownEffect(OllamaChunk)(value).pipe(
          Effect.mapError(() => unreadable(line)),
        );
        if (chunk.error) return yield* refused(200, chunk.error);
        onChunk(chunk);
      }),
    },
  ).pipe(
    Effect.catchTag("OllamaStreamFailed", ({ reason }) =>
      Effect.fail(
        reason === "stalled"
          ? new OllamaTurnFailure({
              message: sourceText("error.agent.turnStalled", { provider: "Ollama" }),
              causeCode: "stalled",
            })
          : new OllamaTurnFailure({
              message: signal.aborted ? "" : sourceText("error.provider.ollamaOffline", { url: root }),
            }),
      ),
    ),
  );
});

function turnFailure(
  cause: Cause.Cause<OllamaTurnFailure | OllamaToolsUnsupported | ProviderClientOperationError>,
  resolved: ResolvedModel,
): OllamaTurnFailure {
  const failure = Option.getOrNull(Cause.findErrorOption(cause));
  return failure instanceof OllamaTurnFailure
    ? failure
    : new OllamaTurnFailure({
        message: sourceText("error.provider.ollamaRequestFailed", { model: resolved.modelId, detail: "" }),
      });
}
