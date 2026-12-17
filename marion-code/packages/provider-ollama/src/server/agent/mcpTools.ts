import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as McpClient from "effect/ai/McpClient";
import type * as McpClientError from "effect/ai/McpClientError";
import * as McpProtocol from "effect/ai/McpProtocol";
import type * as McpSchema from "effect/ai/McpSchema";
import type * as HttpClient from "effect/http/HttpClient";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as AcpSchema from "effect-acp/schema";

import { makeLimitedOutput } from "./commandRunner.ts";
import type { OllamaToolCall, OllamaToolDefinition } from "./ollamaChat.ts";
import { ToolArgumentsError, ToolFailure, type PreparedTool } from "./toolTypes.ts";

const CONNECT_TIMEOUT = "30 seconds";
const LONGEST_TOOL_NAME = 64;
const PROTOCOLS = [
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_03_26,
] as const;

export interface McpProcess {
  readonly cwd: string;
  readonly environment: NodeJS.ProcessEnv;
}

type McpServerEntry = NonNullable<AcpSchema.NewSessionRequest["mcpServers"]>[number];

const NamedValues = Schema.optionalKey(
  Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
);
const decodeHttpServer = Schema.decodeUnknownOption(
  Schema.Struct({ url: Schema.String, headers: NamedValues }),
);
const decodeStdioServer = Schema.decodeUnknownOption(
  Schema.Struct({
    command: Schema.String,
    args: Schema.optionalKey(Schema.Array(Schema.String)),
    env: NamedValues,
  }),
);
const recordOf = (
  entries: ReadonlyArray<{ readonly name: string; readonly value: string }> | undefined,
) => Object.fromEntries((entries ?? []).map(({ name, value }) => [name, value]));

type McpEnv = ChildProcessSpawner.ChildProcessSpawner | HttpClient.HttpClient;

export interface ConnectedMcpTool {
  readonly server: string;
  readonly tool: McpSchema.Tool;
  readonly client: McpClient.McpClient;
  readonly definition: OllamaToolDefinition;
}

export interface McpToolset {
  readonly tools: ReadonlyMap<string, ConnectedMcpTool>;
  readonly unavailableServers: ReadonlyArray<string>;
}

export const NO_MCP_TOOLS: McpToolset = { tools: new Map(), unavailableServers: [] };

const serverName = (server: McpServerEntry): string =>
  typeof server.name === "string" ? server.name : "unnamed";

const toolName = (server: string, tool: string, taken: ReadonlySet<string>): string => {
  const base = `mcp__${server}__${tool}`
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .slice(0, LONGEST_TOOL_NAME);
  let name = base;
  for (let number = 2; taken.has(name); number += 1) {
    const ending = `_${number}`;
    name = `${base.slice(0, LONGEST_TOOL_NAME - ending.length)}${ending}`;
  }
  return name;
};

const connectWith = Effect.fn("OllamaMcp.connectWith")(function* (
  server: McpServerEntry,
  protocol: (typeof PROTOCOLS)[number],
  process: McpProcess,
): Effect.fn.Return<
  McpClient.McpClient | undefined,
  McpClientError.McpClientError,
  McpEnv | Scope.Scope
> {
  const http = decodeHttpServer(server);
  const stdio = decodeStdioServer(server);
  let transport: McpClient.Transport;
  if (Option.isSome(http)) {
    transport = yield* McpClient.http({
      url: http.value.url,
      protocol,
      headers: recordOf(http.value.headers),
    });
  } else if (Option.isSome(stdio)) {
    transport = yield* McpClient.stdio({
      command: ChildProcess.make(stdio.value.command, stdio.value.args ?? [], {
        cwd: process.cwd,
        env: { ...process.environment, ...recordOf(stdio.value.env) },
        extendEnv: false,
      }),
      protocol,
    });
  } else {
    return undefined;
  }
  return yield* McpClient.make({
    name: "marion-code-ollama",
    version: "1.0.0",
    timeout: CONNECT_TIMEOUT,
  }).pipe(Effect.provideService(McpClient.Transport, transport));
});

const connectServer = Effect.fn("OllamaMcp.connectServer")(function* (
  server: McpServerEntry,
  process: McpProcess,
) {
  const [first, ...others] = PROTOCOLS;
  let attempt = connectWith(server, first, process);
  for (const protocol of others) {
    attempt = attempt.pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "UnsupportedError",
        () => connectWith(server, protocol, process),
      ),
    );
  }
  const client = yield* attempt;
  return client === undefined ? undefined : { client, tools: yield* client.listTools() };
});

export const connectMcpTools = Effect.fn("OllamaMcp.connectMcpTools")(function* (
  servers: ReadonlyArray<McpServerEntry>,
  process: McpProcess,
): Effect.fn.Return<McpToolset, never, McpEnv | Scope.Scope> {
  const connections = yield* Effect.forEach(
    servers,
    (server) =>
      connectServer(server, process).pipe(
        Effect.map((connection) => ({ server, connection })),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("An MCP server is not available to the Ollama agent", {
                server: serverName(server),
                cause,
              }).pipe(Effect.as({ server, connection: undefined })),
        ),
      ),
    { concurrency: "unbounded" },
  );
  const tools = new Map<string, ConnectedMcpTool>();
  const unavailableServers: Array<string> = [];
  for (const { server, connection } of connections) {
    if (connection === undefined) {
      unavailableServers.push(serverName(server));
      continue;
    }
    for (const tool of connection.tools) {
      const name = toolName(serverName(server), tool.name, new Set(tools.keys()));
      tools.set(name, {
        server: serverName(server),
        tool,
        client: connection.client,
        definition: {
          type: "function",
          function: {
            name,
            description: tool.description ?? tool.title ?? tool.name,
            parameters: tool.inputSchema,
          },
        },
      });
    }
  }
  return { tools, unavailableServers };
});

const ToolArguments = Schema.Record(Schema.String, Schema.Json);
const decodeToolArguments = Schema.decodeUnknownEffect(
  Schema.Union([ToolArguments, Schema.fromJsonString(ToolArguments)]),
);

const decodeTextResource = Schema.decodeUnknownOption(Schema.Struct({ text: Schema.String }));

const resultText = (result: McpSchema.CallToolResult, limit: number): string => {
  const output = makeLimitedOutput(limit);
  const parts = result.content.map((block) => {
    if (block.type === "text") return String(block.text);
    if (block.type === "resource_link") return `[Link: ${String(block.uri)}]`;
    if (block.type === "resource") {
      const text = Option.getOrUndefined(decodeTextResource(block.resource))?.text;
      if (text !== undefined) return text;
    }
    return `[The tool sent ${String(block.type)} data. It is not shown here.]`;
  });
  const text = parts.join("\n").trim();
  output.append(
    text.length > 0 || result.structuredContent === undefined
      ? text
      : JSON.stringify(result.structuredContent),
  );
  return output.read();
};

export const prepareMcpTool = Effect.fn("OllamaMcp.prepareMcpTool")(function* (
  connected: ConnectedMcpTool,
  call: OllamaToolCall,
  outputCharacters: number,
  onConnectionLost: () => void,
): Effect.fn.Return<PreparedTool<never>, ToolArgumentsError> {
  const input = yield* decodeToolArguments(call.function.arguments).pipe(
    Effect.mapError(
      (error) =>
        new ToolArgumentsError({
          detail: `The arguments of ${call.function.name} are not valid. ${error.message}`,
        }),
    ),
  );
  return {
    view: {
      title: `mcp__${connected.server}__${connected.tool.name}`,
      kind: "other",
      rawInput: { server: connected.server, tool: connected.tool.name, arguments: input },
      fromMcpServer: true,
    },
    asksPermission: true,
    run: Effect.fn("OllamaMcp.callTool")(function* () {
      const result = yield* connected.client
        .callTool({ tool: connected.tool, arguments: input })
        .pipe(
          Effect.mapError((error) => {
            if (error.reason._tag === "ClosedError" || error.reason._tag === "TransportError") {
              onConnectionLost();
            }
            return new ToolFailure({ detail: `The tool failed: ${error.message}` });
          }),
        );
      const text = resultText(result, outputCharacters);
      return {
        text: text.length > 0 ? text : "[The tool sent no text.]",
        failed: result.isError === true,
        rawOutput: { content: text },
      };
    }),
  };
});
