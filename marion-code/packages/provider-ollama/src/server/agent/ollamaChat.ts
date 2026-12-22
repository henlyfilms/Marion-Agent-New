import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import type * as HttpClientResponse from "effect/http/HttpClientResponse";

import { noteOllamaModelUse } from "../recentModels.ts";

export const OLLAMA_KEEP_ALIVE = "90s";

export const OllamaToolCall = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  function: Schema.Struct({ name: Schema.String, arguments: Schema.Unknown }),
});
export type OllamaToolCall = typeof OllamaToolCall.Type;

export const OllamaMessage = Schema.Struct({
  role: Schema.Literals(["system", "user", "assistant", "tool"]),
  content: Schema.String,
  thinking: Schema.optionalKey(Schema.String),
  images: Schema.optionalKey(Schema.Array(Schema.String)),
  tool_calls: Schema.optionalKey(Schema.Array(OllamaToolCall)),
  tool_name: Schema.optionalKey(Schema.String),
  tool_call_id: Schema.optionalKey(Schema.String),
});
export type OllamaMessage = typeof OllamaMessage.Type;

export interface OllamaToolDefinition {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: unknown;
  };
}

const OllamaChatChunk = Schema.Struct({
  error: Schema.optional(Schema.NullOr(Schema.String)),
  message: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        content: Schema.optional(Schema.NullOr(Schema.String)),
        thinking: Schema.optional(Schema.NullOr(Schema.String)),
        tool_calls: Schema.optional(
          Schema.NullOr(
            Schema.Array(
              Schema.Struct({
                id: Schema.optional(Schema.NullOr(Schema.String)),
                function: Schema.Struct({
                  name: Schema.String,
                  arguments: Schema.optional(Schema.Unknown),
                }),
              }),
            ),
          ),
        ),
      }),
    ),
  ),
  done: Schema.optional(Schema.NullOr(Schema.Boolean)),
  done_reason: Schema.optional(Schema.NullOr(Schema.String)),
  prompt_eval_count: Schema.optional(Schema.NullOr(Schema.Number)),
  eval_count: Schema.optional(Schema.NullOr(Schema.Number)),
});

const decodeChunk = Schema.decodeUnknownEffect(Schema.fromJsonString(OllamaChatChunk));
const decodeErrorBody = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String })),
);

const OllamaShowResponse = Schema.Struct({
  capabilities: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  model_info: Schema.optional(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
  parameters: Schema.optional(Schema.NullOr(Schema.String)),
  remote_host: Schema.optional(Schema.NullOr(Schema.String)),
});
const decodeShow = Schema.decodeUnknownEffect(Schema.fromJsonString(OllamaShowResponse));

export interface OllamaModelDetails {
  readonly capabilities: ReadonlyArray<string> | undefined;
  readonly modelInfo: Readonly<Record<string, unknown>>;
  readonly parameters: string;
  readonly remote: boolean;
}

export class OllamaChatError extends Schema.TaggedError<OllamaChatError>()("OllamaChatError", {
  reason: Schema.Literals(["unreachable", "rejected", "broken-answer"]),
  status: Schema.optionalKey(Schema.Number),
  detail: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

export const isContextFullError = (error: OllamaChatError): boolean =>
  error.reason === "rejected" &&
  /context (?:length|size|window)|exceed_context_size|input length exceeds/i.test(error.detail);

export const isToolParseError = (error: OllamaChatError): boolean =>
  error.reason === "rejected" &&
  /pars\w* tool|tool call|invalid character|unexpected end of json|failed to parse/i.test(
    error.detail,
  ) &&
  !isToolsUnsupportedError(error);

export const isToolsUnsupportedError = (error: OllamaChatError): boolean =>
  error.reason === "rejected" && /does not support tools/i.test(error.detail);

export interface OllamaChatRequest {
  readonly baseUrl: string;
  readonly model: string;
  readonly messages: ReadonlyArray<OllamaMessage>;
  readonly tools: ReadonlyArray<OllamaToolDefinition>;
  readonly numCtx: number;
}

export interface OllamaChatReply {
  readonly content: string;
  readonly thinking: string;
  readonly toolCalls: ReadonlyArray<OllamaToolCall>;
  readonly doneReason: string | undefined;
  readonly promptTokens: number | undefined;
  readonly replyTokens: number | undefined;
}

export type OllamaChatDelta =
  | { readonly type: "content"; readonly text: string }
  | { readonly type: "thinking"; readonly text: string };

const unreachable = (baseUrl: string) => (cause: unknown) =>
  new OllamaChatError({
    reason: "unreachable",
    detail: `Ollama at ${baseUrl} did not answer. Make sure that Ollama runs, then try again.`,
    cause,
  });

const connectionLost = (cause: unknown) =>
  new OllamaChatError({
    reason: "broken-answer",
    detail: "The connection to Ollama stopped before the answer was complete. Try again.",
    cause,
  });

const post = Effect.fn("OllamaChat.post")(function* (
  baseUrl: string,
  path: string,
  body: unknown,
): Effect.fn.Return<
  HttpClientResponse.HttpClientResponse,
  OllamaChatError,
  HttpClient.HttpClient | Scope.Scope
> {
  const client = HttpClient.withScope(yield* HttpClient.HttpClient);
  const request = HttpClientRequest.bodyJsonUnsafe(
    HttpClientRequest.post(`${baseUrl}${path}`),
    body,
  );
  const response = yield* client.execute(request).pipe(Effect.mapError(unreachable(baseUrl)));
  if (response.status >= 200 && response.status < 300) return response;
  const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
  const detail = Option.match(decodeErrorBody(text), {
    onNone: () => text.trim().slice(0, 500),
    onSome: (decoded) => decoded.error,
  });
  return yield* new OllamaChatError({
    reason: "rejected",
    status: response.status,
    detail: detail.length > 0 ? detail : `Ollama answered with status ${response.status}.`,
  });
});

export const showOllamaModel = Effect.fn("OllamaChat.showOllamaModel")(function* (
  baseUrl: string,
  model: string,
): Effect.fn.Return<OllamaModelDetails, OllamaChatError, HttpClient.HttpClient> {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const response = yield* post(baseUrl, "/api/show", { model });
      const text = yield* response.text.pipe(Effect.mapError(connectionLost));
      const decoded = yield* decodeShow(text).pipe(
        Effect.mapError(
          (cause) =>
            new OllamaChatError({
              reason: "broken-answer",
              detail: `The server at ${baseUrl} did not answer as Ollama.`,
              cause,
            }),
        ),
      );
      return {
        capabilities: decoded.capabilities ?? undefined,
        modelInfo: decoded.model_info ?? {},
        parameters: decoded.parameters ?? "",
        remote: (decoded.remote_host ?? "").length > 0,
      };
    }),
  );
});

export const streamOllamaChat = Effect.fn("OllamaChat.streamOllamaChat")(function* <R>(
  input: OllamaChatRequest,
  onDelta: (delta: OllamaChatDelta) => Effect.Effect<void, never, R>,
): Effect.fn.Return<OllamaChatReply, OllamaChatError, HttpClient.HttpClient | R> {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      yield* noteOllamaModelUse(input.model);
      const response = yield* post(input.baseUrl, "/api/chat", {
        model: input.model,
        messages: input.messages,
        ...(input.tools.length === 0 ? {} : { tools: input.tools }),
        stream: true,
        truncate: false,
        shift: false,
        keep_alive: OLLAMA_KEEP_ALIVE,
        options: { num_ctx: input.numCtx },
      });
      let content = "";
      let thinking = "";
      let finished = false;
      let doneReason: string | undefined;
      let promptTokens: number | undefined;
      let replyTokens: number | undefined;
      const toolCalls: Array<OllamaToolCall> = [];
      yield* response.stream.pipe(
        Stream.mapError(connectionLost),
        Stream.decodeText(),
        Stream.splitLines,
        Stream.filter((line) => line.trim().length > 0),
        Stream.mapEffect((line) =>
          decodeChunk(line).pipe(
            Effect.mapError(
              (cause) =>
                new OllamaChatError({
                  reason: "broken-answer",
                  detail: "Ollama sent an answer that Marion Code cannot read.",
                  cause,
                }),
            ),
          ),
        ),
        Stream.runForEach(
          Effect.fnUntraced(function* (chunk) {
            if (chunk.error != null) {
              return yield* new OllamaChatError({ reason: "rejected", detail: chunk.error });
            }
            const thought = chunk.message?.thinking ?? "";
            if (thought.length > 0) {
              thinking += thought;
              yield* onDelta({ type: "thinking", text: thought });
            }
            const text = chunk.message?.content ?? "";
            if (text.length > 0) {
              content += text;
              yield* onDelta({ type: "content", text });
            }
            for (const call of chunk.message?.tool_calls ?? []) {
              toolCalls.push({
                ...(call.id == null ? {} : { id: call.id }),
                function: { name: call.function.name, arguments: call.function.arguments ?? {} },
              });
            }
            if (chunk.done === true) {
              finished = true;
              doneReason = chunk.done_reason ?? undefined;
              promptTokens = chunk.prompt_eval_count ?? undefined;
              replyTokens = chunk.eval_count ?? undefined;
            }
          }),
        ),
      );
      if (!finished) return yield* connectionLost(undefined);
      return { content, thinking, toolCalls, doneReason, promptTokens, replyTokens };
    }),
  );
});
