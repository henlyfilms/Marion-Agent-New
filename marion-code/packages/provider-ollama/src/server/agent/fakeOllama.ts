import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export interface FakeOllamaModel {
  readonly name: string;
  readonly capabilities?: ReadonlyArray<string>;
  readonly size?: number;
  readonly modelInfo?: Readonly<Record<string, unknown>>;
  readonly parameters?: string;
}

const FakeChatMessage = Schema.Struct({
  role: Schema.String,
  content: Schema.String,
  images: Schema.optionalKey(Schema.Array(Schema.String)),
  tool_name: Schema.optionalKey(Schema.String),
  tool_calls: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        function: Schema.Struct({ name: Schema.String, arguments: Schema.Unknown }),
      }),
    ),
  ),
});
export type FakeChatMessage = typeof FakeChatMessage.Type;

const FakeChatRequest = Schema.Struct({
  model: Schema.String,
  stream: Schema.Boolean,
  truncate: Schema.optionalKey(Schema.Boolean),
  shift: Schema.optionalKey(Schema.Boolean),
  keep_alive: Schema.String,
  options: Schema.Struct({ num_ctx: Schema.Number }),
  messages: Schema.Array(FakeChatMessage),
  tools: Schema.optionalKey(
    Schema.Array(Schema.Struct({ function: Schema.Struct({ name: Schema.String }) })),
  ),
});
export type FakeChatRequest = typeof FakeChatRequest.Type;

export interface FakeChatReply {
  readonly content?: string;
  readonly thinking?: string;
  readonly calls?: ReadonlyArray<readonly [name: string, input: unknown]>;
  readonly doneReason?: string;
  readonly promptTokens?: number;
  readonly hold?: boolean;
  readonly status?: number;
  readonly error?: string;
}

export interface FakeOllama {
  readonly address: string;
  readonly chats: Array<FakeChatRequest>;
  readonly state: {
    models: ReadonlyArray<FakeOllamaModel>;
    tagsStatus: number;
    beforeShow: Effect.Effect<void>;
    reply: (request: FakeChatRequest) => FakeChatReply;
    endedByClient: number;
  };
}

export const TOOL_MODEL: FakeOllamaModel = {
  name: "qwen3:8b",
  capabilities: ["completion", "tools"],
  size: 5_200_000_000,
  modelInfo: { "general.architecture": "qwen3", "qwen3.context_length": 40_960 },
};

export const lastMessage = (request: FakeChatRequest): FakeChatMessage =>
  request.messages[request.messages.length - 1] ?? { role: "", content: "" };

export const toolResults = (request: FakeChatRequest): ReadonlyArray<string> =>
  request.messages.flatMap((message) => (message.role === "tool" ? [message.content] : []));

const answerLines = (model: string, answer: FakeChatReply): string => {
  const line = (message: unknown, rest: Readonly<Record<string, unknown>> = { done: false }) =>
    `${JSON.stringify({ model, message, ...rest })}\n`;
  const lines: Array<string> = [];
  if (answer.thinking !== undefined) {
    lines.push(line({ role: "assistant", content: "", thinking: answer.thinking }));
  }
  if (answer.content !== undefined) {
    lines.push(line({ role: "assistant", content: answer.content }));
  }
  if (answer.calls !== undefined) {
    const tool_calls = answer.calls.map(([name, input]) => ({
      function: { name, arguments: input },
    }));
    lines.push(line({ role: "assistant", content: "", tool_calls }));
  }
  if (answer.hold === true) return lines.join("");
  if (answer.error !== undefined) {
    return [...lines, `${JSON.stringify({ error: answer.error })}\n`].join("");
  }
  const ending = {
    done: true,
    done_reason: answer.doneReason ?? "stop",
    eval_count: 10,
    ...(answer.promptTokens === undefined ? {} : { prompt_eval_count: answer.promptTokens }),
  };
  return [...lines, line({ role: "assistant", content: "" }, ending)].join("");
};

export const startFakeOllama = Effect.fn("FakeOllama.start")(function* (
  models: ReadonlyArray<FakeOllamaModel>,
  reply: (request: FakeChatRequest) => FakeChatReply = () => ({ content: "Done." }),
) {
  const server = Context.get(
    yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest)),
    HttpServer.HttpServer,
  );
  const chats: Array<FakeChatRequest> = [];
  const state: FakeOllama["state"] = {
    models,
    tagsStatus: 200,
    beforeShow: Effect.void,
    reply,
    endedByClient: 0,
  };
  const chat = Effect.gen(function* () {
    const request = yield* HttpServerRequest.schemaBodyJson(FakeChatRequest);
    chats.push(request);
    const answer = state.reply(request);
    if (answer.status !== undefined) {
      return HttpServerResponse.jsonUnsafe(
        { error: answer.error ?? "broken" },
        { status: answer.status },
      );
    }
    const lines = Stream.make(answerLines(request.model, answer));
    const body =
      answer.hold === true
        ? lines.pipe(
            Stream.concat(Stream.never),
            Stream.ensuring(
              Effect.sync(() => {
                state.endedByClient += 1;
              }),
            ),
          )
        : lines;
    return HttpServerResponse.stream(Stream.encodeText(body), {
      contentType: "application/x-ndjson",
    });
  });
  const show = Effect.gen(function* () {
    const { model } = yield* HttpServerRequest.schemaBodyJson(
      Schema.Struct({ model: Schema.String }),
    );
    yield* state.beforeShow;
    const found = state.models.find(({ name }) => name === model);
    return found === undefined
      ? HttpServerResponse.jsonUnsafe({ error: `model '${model}' not found` }, { status: 404 })
      : HttpServerResponse.jsonUnsafe({
          capabilities: found.capabilities,
          model_info: found.modelInfo ?? {},
          parameters: found.parameters ?? "",
        });
  });
  yield* HttpServer.serveEffect(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      switch (request.url) {
        case "/api/version":
          return HttpServerResponse.jsonUnsafe({ version: "0.40.21" });
        case "/api/tags":
          return state.tagsStatus === 200
            ? HttpServerResponse.jsonUnsafe({
                models: state.models.map(({ name, capabilities, size }) => ({
                  name,
                  model: name,
                  capabilities,
                  size,
                })),
              })
            : HttpServerResponse.jsonUnsafe({ error: "broken" }, { status: state.tagsStatus });
        case "/api/show":
          return yield* show;
        case "/api/chat":
          return yield* chat;
        default:
          return HttpServerResponse.jsonUnsafe({ error: "not found" }, { status: 404 });
      }
    }).pipe(Effect.interruptible),
  ).pipe(Effect.provideService(HttpServer.HttpServer, server));
  const ollama: FakeOllama = { address: HttpServer.formatAddress(server.address), chats, state };
  return ollama;
});
