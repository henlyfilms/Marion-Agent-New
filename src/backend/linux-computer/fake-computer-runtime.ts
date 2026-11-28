import type { DockerState, LinuxComputerState } from "@openbot/contracts/ipc";
import { Effect } from "effect";
import { backgroundJob, newJobId, normalizedKeys, outputTail, shellTimeoutSeconds, typeChunks } from "./computer-rules";
import { ComputerFailed, type ComputerRuntimeShape, type ShellResult } from "./computer-runtime";

export interface FakeComputerCall {
  agentId: string;
  operation: string;
  detail: string;
}

export interface FakeComputerRuntime extends ComputerRuntimeShape {
  readonly calls: FakeComputerCall[];
  readonly states: Map<string, LinuxComputerState>;
  readonly volumes: Set<string>;
  shellOutput: (command: string) => { exitCode: number; output: string };
  dockerState: DockerState;
}

export const FAKE_SCREENSHOT = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

export function makeFakeComputerRuntime(): FakeComputerRuntime {
  const calls: FakeComputerCall[] = [];
  const states = new Map<string, LinuxComputerState>();
  const volumes = new Set<string>();
  const record = (agentId: string, operation: string, detail = "") => calls.push({ agentId, operation, detail });
  const unavailable = () =>
    runtime.dockerState === "found"
      ? null
      : new ComputerFailed({
          code: runtime.dockerState === "missing" ? "docker-missing" : "docker-down",
          message: runtime.dockerState,
        });
  const ensure = (agentId: string) =>
    Effect.suspend(() => {
      const failure = unavailable();
      if (failure) return Effect.fail(failure);
      const started = states.get(agentId) !== "running";
      states.set(agentId, "running");
      volumes.add(agentId);
      if (started) record(agentId, "start");
      return Effect.succeed({ agentId, name: `fake-${agentId}`, started });
    });
  const act = (agentId: string, operation: string, detail = "") =>
    ensure(agentId).pipe(Effect.andThen(Effect.sync(() => record(agentId, operation, detail))));
  const runtime: FakeComputerRuntime = {
    calls,
    states,
    volumes,
    dockerState: "found",
    shellOutput: () => ({ exitCode: 0, output: "ok\n" }),
    docker: () => Effect.sync(() => runtime.dockerState),
    ensure,
    screenshot: (agentId) =>
      act(agentId, "screenshot").pipe(Effect.as({ jpeg: FAKE_SCREENSHOT, width: 1280, height: 800 })),
    click: (agentId, input) => act(agentId, "click", `${input.x},${input.y},${input.button},${input.double}`),
    type: (agentId, text) =>
      Effect.forEach(typeChunks(text), (chunk) => act(agentId, "type", String(chunk.length))).pipe(Effect.asVoid),
    key: (agentId, keys) => {
      const normalized = normalizedKeys(keys);
      return normalized === null
        ? Effect.fail(new ComputerFailed({ code: "invalid-input", message: "keys" }))
        : act(agentId, "key", normalized);
    },
    scroll: (agentId, input) => act(agentId, "scroll", `${input.direction},${input.amount}`),
    drag: (agentId, input) => act(agentId, "drag", `${input.startX},${input.startY},${input.endX},${input.endY}`),
    openBrowser: (agentId, url) => act(agentId, "openBrowser", url),
    shell: (agentId, input) =>
      act(
        agentId,
        "shell",
        `${input.background ? "background" : shellTimeoutSeconds(input.timeoutSeconds)}:${input.command}`,
      ).pipe(
        Effect.map((): ShellResult => {
          if (input.background) return { kind: "background", ...backgroundJob(newJobId(0, () => 0)), pid: "42" };
          const result = runtime.shellOutput(input.command);
          return { kind: "finished", exitCode: result.exitCode, output: outputTail(result.output), timedOut: false };
        }),
      ),
    hibernate: (agentId) =>
      Effect.sync(() => {
        if (states.get(agentId) === "running") {
          states.set(agentId, "stopped");
          record(agentId, "hibernate");
        }
      }),
    status: (agentId) => Effect.sync(() => ({ state: states.get(agentId) ?? "absent", error: null })),
    remove: (agentId, options) =>
      Effect.sync(() => {
        states.delete(agentId);
        if (options.volume) volumes.delete(agentId);
        record(agentId, "remove", options.volume ? "volume" : "keep-volume");
      }),
    running: () =>
      Effect.sync(() => [...states].filter(([, state]) => state === "running").map(([agentId]) => agentId)),
    stopAll: () =>
      Effect.sync(() => {
        for (const [agentId, state] of states)
          if (state === "running") {
            states.set(agentId, "stopped");
            record(agentId, "hibernate");
          }
      }),
  };
  return runtime;
}
