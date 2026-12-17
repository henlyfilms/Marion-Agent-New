import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { runOllamaAgent } from "@marion-code/provider-ollama/agent";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as References from "effect/References";

const layerAgent = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layer,
  NodeHttpClient.layerNodeHttp,
  Layer.succeed(References.LogToStderr, true),
);

export function runOllamaAgentCli() {
  NodeRuntime.runMain(runOllamaAgent.pipe(Effect.provide(layerAgent)));
}
