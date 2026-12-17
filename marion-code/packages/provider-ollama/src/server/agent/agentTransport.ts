import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";
import type * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import type * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { runOllamaAgent } from "./agent.ts";
import type { OllamaAgentConfig } from "./agentConfig.ts";
import type { TurnEnv } from "./turn.ts";

const NO_PROCESS = ChildProcessSpawner.ProcessId(2_147_483_647);
const ENDED = ChildProcessSpawner.ExitCode(0);
const FAILED = ChildProcessSpawner.ExitCode(1);

export const ollamaAgentTransport = Effect.fn("OllamaAgent.transport")(function* (
  config: OllamaAgentConfig,
) {
  const services = yield* Effect.context<Exclude<TurnEnv, HttpClient.HttpClient>>();
  return ChildProcessSpawner.make(
    Effect.fnUntraced(function* () {
      const encoder = new TextEncoder();
      const toAgent = yield* Queue.unbounded<Uint8Array, Cause.Done<void>>();
      const fromAgent = yield* Queue.unbounded<Uint8Array, Cause.Done<void>>();
      const ended = yield* Deferred.make<ChildProcessSpawner.ExitCode>();
      const agent = yield* runOllamaAgent(config).pipe(
        Effect.provideService(
          Stdio.Stdio,
          Stdio.make({
            args: Effect.succeed([]),
            stdin: Stream.fromQueue(toAgent),
            stdout: () =>
              Sink.forEach((chunk: string | Uint8Array) =>
                Queue.offer(fromAgent, typeof chunk === "string" ? encoder.encode(chunk) : chunk),
              ),
            stderr: () => Sink.drain,
          }),
        ),
        Effect.provide(NodeHttpClient.layerNodeHttp),
        Effect.provideContext(services),
        Effect.tapCause((cause) => Effect.logWarning("The Ollama agent stopped", { cause })),
        Effect.onExit((exit) =>
          Deferred.succeed(ended, Exit.isSuccess(exit) ? ENDED : FAILED).pipe(
            Effect.andThen(Queue.end(fromAgent)),
          ),
        ),
        Effect.forkScoped,
      );
      return ChildProcessSpawner.makeHandle({
        pid: NO_PROCESS,
        exitCode: Deferred.await(ended),
        exitStatus: Effect.map(Deferred.await(ended), (code) => ({
          _tag: "Exited" as const,
          code,
        })),
        isRunning: Effect.map(Deferred.isDone(ended), (done) => !done),
        kill: () => Fiber.interrupt(agent),
        stdin: Sink.forEach((chunk: Uint8Array) => Queue.offer(toAgent, chunk)).pipe(
          Sink.ensuring(Queue.end(toAgent)),
        ),
        stdout: Stream.fromQueue(fromAgent),
        stderr: Stream.empty,
        all: Stream.empty,
        getInputFd: () => Sink.drain,
        getOutputFd: () => Stream.empty,
        unref: Effect.succeed(Effect.void),
      });
    }),
  );
});
