import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { composedCustomModelId, customProviderOfModel } from "@marion/contracts/ipc";
import { type DynamicRecord, isString } from "@marion/contracts/runtime-values";
import { sourceText } from "@marion/i18n/source";
import { redactText } from "@marion/logging";
import { Cause, Effect, Exit, Option, Schema, Scope } from "effect";
import type { AcpHistoryPersistence } from "./acp-client";
import { TurnContext } from "./agent/turn-context";
import type { AgentClient, AgentProvider, DiagnosticOrigin } from "./agent-client";
import {
  discoverOllamaModels,
  OLLAMA_DISCOVERY_TIMEOUT_MS,
  type OllamaTarget,
  ollamaErrorDetail,
  ollamaHeaders,
  ollamaRootUrl,
} from "./ollama-http";
import { type CustomProviderConfig, type CustomProviderSource, customProviderSecretValues } from "./opencode-config";
import {
  type AppServerNotification,
  type AppServerRequest,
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

export interface OllamaClientOptions {
  readonly endpoints: CustomProviderSource;
  readonly requestTimeoutMs?: number;
  readonly discoveryTimeoutMs?: number;
  readonly history?: AcpHistoryPersistence | undefined;
  readonly profileGeneration?: boolean;
}

interface ClientEvents {
  notification: [notification: AppServerNotification];
  request: [request: AppServerRequest];
  diagnostic: [message: string, origin?: DiagnosticOrigin];
  exit: [error: Error];
}

interface OllamaMessage {
  role: "system" | "user" | "assistant";
  content: string;
  images?: string[];
}

interface OllamaTurn {
  readonly id: string;
  readonly controller: AbortController;
  stopped: boolean;
}

interface OllamaThread {
  readonly id: string;
  instructions: string;
  readonly messages: OllamaMessage[];
  turn: OllamaTurn | null;
  model: string | null;
}

interface ResolvedModel {
  readonly endpoint: CustomProviderConfig;
  readonly modelId: string;
}

const OllamaChunk = Schema.Struct({
  message: Schema.optional(
    Schema.Struct({ content: Schema.optional(Schema.String), thinking: Schema.optional(Schema.String) }),
  ),
  done: Schema.optional(Schema.Boolean),
  error: Schema.optional(Schema.String),
  prompt_eval_count: Schema.optional(Schema.Number),
  eval_count: Schema.optional(Schema.Number),
});
type OllamaChunk = typeof OllamaChunk.Type;

class OllamaTurnFailure extends Schema.TaggedError<OllamaTurnFailure>()("OllamaTurnFailure", {
  message: Schema.String,
}) {}

const MODEL_MISSING = /\bmodel\b.{0,200}\bnot found\b|\bpull\b.{0,40}\bfirst\b/iu;

export class OllamaAgentClient extends EventEmitter<ClientEvents> implements AgentClient {
  readonly provider: AgentProvider = "ollama";
  readonly contextCompaction = "handoff";
  readonly turnContext = true;
  readonly imageInput = (): boolean => true;
  readonly #options: OllamaClientOptions;
  readonly #threads = new Map<string, OllamaThread>();
  readonly #turnContext = new TurnContext();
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
  respond(_id: RequestId, _result: unknown): void {}
  respondError(_id: RequestId, _error: RpcError): void {}

  readonly stop = Effect.fn("OllamaAgentClient.stop")(function* (this: OllamaAgentClient) {
    this.#running = false;
    for (const thread of this.#threads.values()) {
      if (!thread.turn) continue;
      thread.turn.stopped = true;
      thread.turn.controller.abort();
    }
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
          account: this.#options.endpoints().length > 0 ? { type: "ollama", email: null } : null,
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

  readonly #listModels = Effect.fn("OllamaAgentClient.listModels")(function* (this: OllamaAgentClient) {
    yield* Effect.forEach(
      this.#options.endpoints(),
      (endpoint) =>
        discoverOllamaModels(targetOf(endpoint), this.#options.discoveryTimeoutMs ?? OLLAMA_DISCOVERY_TIMEOUT_MS),
      { concurrency: "unbounded", discard: true },
    );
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
    const known = this.#threads.get(id);
    if (known) {
      known.instructions = instructions || known.instructions;
      this.#turnContext.set(id, params, true);
      return { thread: { id } };
    }
    const messages = requested ? yield* this.#savedMessages(requested) : [];
    this.#threads.set(id, { id, instructions, messages, turn: null, model: getString(params, "model") });
    this.#turnContext.set(id, params, resume);
    return { thread: { id } };
  });

  readonly #savedMessages = Effect.fn("OllamaAgentClient.savedMessages")(function* (
    this: OllamaAgentClient,
    threadId: string,
  ) {
    const read = this.#options.history?.read;
    if (!read) return [];
    const turns: ThreadItem[][] = [];
    yield* read({ threadId, items: "full" }, (fragment) =>
      Effect.sync(() => {
        turns.unshift(fragment.items);
        return true;
      }),
    ).pipe(Effect.catch(() => Effect.void));
    return turns.flatMap((items) => items.flatMap(historyMessage));
  });

  readonly #readThread = Effect.fn("OllamaAgentClient.readThread")(function* (
    this: OllamaAgentClient,
    params: unknown,
  ) {
    const id = yield* providerSync(() => requiredString(params, "threadId"));
    const turns: Array<{ id: string; status?: string; items: ThreadItem[] }> = [];
    const read = this.#options.history?.read;
    if (read && isRecord(params) && params.includeTurns === true)
      yield* read({ threadId: id, items: "full" }, (fragment) =>
        Effect.sync(() => {
          turns.unshift({
            id: fragment.turnId,
            ...(fragment.status ? { status: fragment.status } : {}),
            items: fragment.items,
          });
          return true;
        }),
      );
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
    const prompt = yield* userPrompt(params);
    const context = this.#turnContext.take(thread.id, prompt.text.startsWith("/"));
    const user: OllamaMessage = {
      role: "user",
      content: [...context, prompt.text].filter((part) => part.length > 0).join("\n\n"),
      ...(prompt.images.length > 0 ? { images: prompt.images } : {}),
    };
    const turn: OllamaTurn = { id: randomUUID(), controller: new AbortController(), stopped: false };
    thread.turn = turn;
    const startedAt = Date.now();
    this.#notify(thread, "turn/started", { turn: { id: turn.id, status: "inProgress" } });
    yield* this.#runTurn(thread, turn, resolved, user, prompt.text, startedAt).pipe(Effect.forkIn(this.#scope));
    return { turn: { id: turn.id, status: "inProgress" } };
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
    user: OllamaMessage,
    shownText: string,
    startedAt: number,
  ) {
    const itemId = `${turn.id}:message`;
    const reasoningId = `${turn.id}:reasoning`;
    let text = "";
    let thinking = "";
    let usage: { input: number; output: number } | null = null;
    const messages: OllamaMessage[] = [
      ...(thread.instructions ? [{ role: "system" as const, content: thread.instructions }] : []),
      ...thread.messages,
      user,
    ];
    const outcome = yield* Effect.exit(
      streamChat(resolved, messages, turn.controller.signal, (chunk) => {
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
        if (chunk.done && chunk.prompt_eval_count !== undefined && chunk.eval_count !== undefined)
          usage = { input: chunk.prompt_eval_count, output: chunk.eval_count };
      }),
    );
    if (thinking)
      this.#notify(thread, "item/completed", {
        item: { id: reasoningId, type: "reasoning", text: this.#redact(thinking), status: "completed" },
      });
    const answer: ThreadItem = { id: itemId, type: "agentMessage", text: this.#redact(text) };
    if (text) this.#notify(thread, "item/completed", { item: answer });
    const status = turn.stopped ? "interrupted" : Exit.isSuccess(outcome) ? "completed" : "failed";
    if (status === "completed" || (status === "interrupted" && text)) {
      thread.messages.push({ role: "user", content: user.content }, { role: "assistant", content: text });
    }
    if (status === "failed") {
      this.#turnContext.resend(thread.id);
      const message = Exit.isFailure(outcome) ? failureMessage(outcome.cause, resolved) : null;
      if (message) this.#notify(thread, "error", { error: { message: this.#redact(message) }, willRetry: false });
    }
    if (usage !== null) {
      const counted: { input: number; output: number } = usage;
      this.#notify(thread, "marion/usage", {
        usage: { inputTokens: counted.input, outputTokens: counted.output, cachedReadTokens: 0, cachedWriteTokens: 0 },
      });
    }
    const append = this.#options.history?.append;
    if (append && !this.#options.profileGeneration)
      yield* append(thread.id, {
        turnId: turn.id,
        startedAt,
        status,
        items: [
          { id: `${turn.id}:user`, type: "userMessage", content: [{ type: "text", text: shownText }] },
          ...(text ? [answer] : []),
        ],
        complete: true,
      }).pipe(Effect.catch(() => Effect.void));
    if (thread.turn === turn) thread.turn = null;
    this.#notify(thread, "turn/completed", { turn: { id: turn.id, status } });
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

function targetOf(endpoint: CustomProviderConfig): OllamaTarget {
  return { id: endpoint.id, baseUrl: endpoint.baseUrl, apiKey: endpoint.apiKey, headers: endpoint.headers };
}

function historyMessage(item: ThreadItem): OllamaMessage[] {
  if (item.type === "userMessage") {
    const text = (item.content ?? []).flatMap((part) => (isString(part.text) ? [part.text] : [])).join("\n");
    return text ? [{ role: "user", content: text }] : [];
  }
  if (item.type === "agentMessage" && isString(item.text) && item.text)
    return [{ role: "assistant", content: item.text }];
  return [];
}

const userPrompt = Effect.fn("OllamaAgentClient.userPrompt")(function* (params: unknown) {
  const texts: string[] = [];
  const images: string[] = [];
  for (const item of getArray(params, "input")) {
    if (!isRecord(item)) continue;
    if (item.type === "text" && isString(item.text)) texts.push(item.text);
    if (item.type === "mention" && isString(item.path)) texts.push(`Attached local file: ${item.path}`);
    if (item.type === "localImage" && isString(item.path)) {
      const path = item.path;
      const bytes = yield* Effect.tryPromise({ try: () => readFile(path), catch: providerFailure });
      images.push(bytes.toString("base64"));
    }
  }
  const text = texts.join("\n\n");
  if (!text && images.length === 0)
    return yield* providerFailure(new Error(sourceText("error.provider.ollamaEmptyInput")));
  return { text, images };
});

const streamChat = Effect.fn("OllamaAgentClient.streamChat")(function* (
  resolved: ResolvedModel,
  messages: readonly OllamaMessage[],
  signal: AbortSignal,
  onChunk: (chunk: OllamaChunk) => void,
) {
  const root = ollamaRootUrl(resolved.endpoint.baseUrl);
  const response = yield* Effect.tryPromise({
    try: () =>
      fetch(`${root}/api/chat`, {
        method: "POST",
        headers: ollamaHeaders(targetOf(resolved.endpoint), true),
        body: JSON.stringify({ model: resolved.modelId, messages, stream: true }),
        redirect: "manual",
        signal,
      }),
    catch: () =>
      new OllamaTurnFailure({
        message: signal.aborted ? "" : sourceText("error.provider.ollamaOffline", { url: root }),
      }),
  });
  if (!response.ok) {
    const detail = ollamaErrorDetail(yield* Effect.promise(() => response.text().catch(() => "")));
    return yield* new OllamaTurnFailure({
      message:
        response.status === 404 || MODEL_MISSING.test(detail)
          ? sourceText("error.provider.ollamaModelMissing", { model: resolved.modelId })
          : sourceText("error.provider.ollamaRequestFailed", { model: resolved.modelId, detail }),
    });
  }
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let pending = "";
  const handle = (line: string) =>
    Effect.gen(function* () {
      if (!line.trim()) return;
      const chunk = yield* Effect.try({
        try: (): unknown => JSON.parse(line),
        catch: () =>
          new OllamaTurnFailure({
            message: sourceText("error.provider.ollamaRequestFailed", {
              model: resolved.modelId,
              detail: line.slice(0, 200),
            }),
          }),
      }).pipe(
        Effect.flatMap((value) =>
          Schema.decodeUnknownEffect(OllamaChunk)(value).pipe(
            Effect.mapError(
              () =>
                new OllamaTurnFailure({
                  message: sourceText("error.provider.ollamaRequestFailed", {
                    model: resolved.modelId,
                    detail: line.slice(0, 200),
                  }),
                }),
            ),
          ),
        ),
      );
      if (chunk.error) {
        return yield* new OllamaTurnFailure({
          message: MODEL_MISSING.test(chunk.error)
            ? sourceText("error.provider.ollamaModelMissing", { model: resolved.modelId })
            : sourceText("error.provider.ollamaRequestFailed", { model: resolved.modelId, detail: chunk.error }),
        });
      }
      onChunk(chunk);
    });
  yield* Effect.acquireUseRelease(
    Effect.succeed(reader),
    (body) =>
      Effect.gen(function* () {
        for (;;) {
          const part = yield* Effect.tryPromise({
            try: () => body.read(),
            catch: () =>
              new OllamaTurnFailure({
                message: signal.aborted ? "" : sourceText("error.provider.ollamaOffline", { url: root }),
              }),
          });
          if (part.done) break;
          pending += decoder.decode(part.value, { stream: true });
          let newline = pending.indexOf("\n");
          while (newline >= 0) {
            yield* handle(pending.slice(0, newline));
            pending = pending.slice(newline + 1);
            newline = pending.indexOf("\n");
          }
        }
        yield* handle(pending + decoder.decode());
      }),
    (body) =>
      Effect.promise(() => body.cancel().catch(() => undefined)).pipe(
        Effect.ensuring(Effect.sync(() => body.releaseLock())),
      ),
  );
});

function failureMessage(
  cause: Cause.Cause<OllamaTurnFailure | ProviderClientOperationError>,
  resolved: ResolvedModel,
): string | null {
  const failure = Option.getOrNull(Cause.findErrorOption(cause));
  if (failure instanceof OllamaTurnFailure) return failure.message || null;
  return sourceText("error.provider.ollamaRequestFailed", { model: resolved.modelId, detail: "" });
}
