import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { connectMcpTools, prepareMcpTool } from "./mcpTools.ts";

const FAKE_MCP_SERVER = `import { createInterface } from "node:readline";
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") {
    send({ id, result: {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "fake", version: "1.0.0" },
    } });
  } else if (method === "tools/list") {
    send({ id, result: { tools: [
      { name: "greet me", description: "Greets.", inputSchema: { type: "object" } },
      { name: "greet_me", description: "Greets too.", inputSchema: { type: "object" } },
      { name: "end", description: "Ends.", inputSchema: { type: "object" } },
    ] } });
  } else if (method === "tools/call") {
    if (params.name === "end") process.exit(0);
    const text = process.env.GREETING + " " + params.arguments.name + " from " + process.cwd().split("-").slice(0, 3).join("-").split("/").pop();
    send({ id, result: { content: [{ type: "text", text }], isError: params.arguments.name === "nobody" } });
  } else {
    send({ id, result: {} });
  }
});
`;

const connectFake = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "mc-ollama-mcp-" });
  const script = path.join(directory, "server.mjs");
  yield* fileSystem.writeFileString(script, FAKE_MCP_SERVER);
  return yield* connectMcpTools(
    [
      {
        type: "stdio",
        name: "fake",
        command: process.execPath,
        args: [script],
        env: [{ name: "GREETING", value: "Hello" }],
      },
      {
        type: "stdio",
        name: "broken",
        command: path.join(directory, "missing"),
        args: [],
        env: [],
      },
    ],
    { cwd: yield* fileSystem.realPath(directory), environment: { PATH: "/usr/bin:/bin" } },
  );
});

it.layer(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer), { excludeTestServices: true })(
  "the MCP tools",
  (it) => {
    it.effect("gives the tools of a server to the model and names a broken server", () =>
      Effect.gen(function* () {
        const toolset = yield* connectFake;
        assert.deepEqual(
          [...toolset.tools.keys()],
          ["mcp__fake__greet_me", "mcp__fake__greet_me_2", "mcp__fake__end"],
        );
        assert.deepEqual(toolset.unavailableServers, ["broken"]);
        const tool = toolset.tools.get("mcp__fake__greet_me");
        assert.isDefined(tool);
        if (tool === undefined) return;
        const call = (input: unknown) =>
          prepareMcpTool(
            tool,
            { function: { name: "mcp__fake__greet_me", arguments: input } },
            2_000,
            () => undefined,
          );
        const prepared = yield* call({ name: "Ada" });
        assert.isTrue(prepared.asksPermission);
        assert.deepEqual(prepared.view.rawInput, {
          server: "fake",
          tool: "greet me",
          arguments: { name: "Ada" },
        });
        assert.equal((yield* prepared.run(() => Effect.void)).text, "Hello Ada from mc-ollama-mcp");
        assert.isTrue((yield* (yield* call('{"name":"nobody"}')).run(() => Effect.void)).failed);
        const invalid = yield* call(["no"]).pipe(Effect.flip);
        assert.include(invalid.message, "are not valid");
      }),
    );

    it.effect("reports a lost connection", () =>
      Effect.gen(function* () {
        const toolset = yield* connectFake;
        const tool = toolset.tools.get("mcp__fake__end");
        assert.isDefined(tool);
        if (tool === undefined) return;
        let lost = false;
        const prepared = yield* prepareMcpTool(
          tool,
          { function: { name: "mcp__fake__end", arguments: {} } },
          2_000,
          () => {
            lost = true;
          },
        );
        const error = yield* prepared
          .run(() => Effect.void)
          .pipe(Effect.timeout("20 seconds"), Effect.flip);
        assert.equal(error._tag, "ToolFailure");
        assert.isTrue(lost);
      }),
    );
  },
);
