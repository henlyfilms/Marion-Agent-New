import { createServer, type ServerResponse } from "node:http";
import { Schema } from "effect";

const ChatRequest = Schema.Struct({
  model: Schema.String,
  keep_alive: Schema.String,
  options: Schema.Struct({ num_ctx: Schema.Number }),
  messages: Schema.Array(Schema.Struct({ role: Schema.String, content: Schema.String })),
  tools: Schema.optionalKey(Schema.Array(Schema.Struct({ function: Schema.Struct({ name: Schema.String }) }))),
});
export type FakeOllamaChat = typeof ChatRequest.Type;
const decodeChat = Schema.decodeUnknownSync(Schema.fromJsonString(ChatRequest));

type FakeToolInput = Readonly<Record<string, string>>;

interface FakeChunk {
  message: {
    role: "assistant";
    content: string;
    tool_calls?: { function: { name: string; arguments: FakeToolInput } }[];
  };
  done: boolean;
  done_reason?: string;
}

export interface FakeOllamaReply {
  content?: string;
  call?: readonly [name: string, input: FakeToolInput];
  hold?: boolean;
}

export interface FakeOllamaServer {
  readonly address: string;
  readonly chats: FakeOllamaChat[];
  readonly state: { reply: (chat: FakeOllamaChat) => FakeOllamaReply; endedByClient: number };
  close(): Promise<void>;
}

const MODEL = "qwen3:8b";

export function fakeOllamaToolResults(chat: FakeOllamaChat | undefined): string[] {
  const messages = chat?.messages ?? [];
  const request = messages.findLastIndex((message) => message.role === "user");
  return messages.slice(request + 1).flatMap((message) => (message.role === "tool" ? [message.content] : []));
}

export async function startFakeOllamaServer(): Promise<FakeOllamaServer> {
  const chats: FakeOllamaChat[] = [];
  const state: FakeOllamaServer["state"] = { reply: () => ({ content: "OK from fake Ollama" }), endedByClient: 0 };
  const json = (response: ServerResponse, status: number, value: unknown) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(value));
  };
  const answer = (body: string, response: ServerResponse) => {
    const chat = decodeChat(body);
    chats.push(chat);
    const reply = state.reply(chat);
    const send = (value: FakeChunk) => response.write(`${JSON.stringify({ model: chat.model, ...value })}\n`);
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    if (reply.content !== undefined) send({ message: { role: "assistant", content: reply.content }, done: false });
    if (reply.call !== undefined) {
      const [name, input] = reply.call;
      send({
        message: { role: "assistant", content: "", tool_calls: [{ function: { name, arguments: input } }] },
        done: false,
      });
    }
    if (reply.hold === true) {
      response.on("close", () => {
        state.endedByClient += 1;
      });
      return;
    }
    send({ message: { role: "assistant", content: "" }, done: true, done_reason: "stop" });
    response.end();
  };
  const server = createServer((request, response) => {
    const parts: Buffer[] = [];
    request.on("data", (part: Buffer) => parts.push(part));
    request.on("end", () => {
      const body = Buffer.concat(parts).toString("utf8");
      if (request.url === "/api/version") json(response, 200, { version: "0.40.21" });
      else if (request.url === "/api/tags")
        json(response, 200, {
          models: [{ name: MODEL, model: MODEL, size: 5_200_000_000, capabilities: ["completion", "tools"] }],
        });
      else if (request.url === "/api/show")
        json(response, 200, {
          capabilities: ["completion", "tools"],
          model_info: { "general.architecture": "qwen3", "qwen3.context_length": 40_960 },
          parameters: "",
        });
      else if (request.url === "/api/chat") answer(body, response);
      else json(response, 404, { error: "not found" });
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("The fake Ollama server has no port.");
  return {
    address: `http://127.0.0.1:${address.port}`,
    chats,
    state,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
