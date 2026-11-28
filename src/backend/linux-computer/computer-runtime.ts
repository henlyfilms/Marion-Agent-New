import type {
  DockerState,
  LinuxComputerMouseButton,
  LinuxComputerScrollDirection,
  LinuxComputerState,
} from "@openbot/contracts/ipc";
import { Context, type Effect, Schema } from "effect";

export const COMPUTER_FAILURE_CODES = [
  "docker-missing",
  "docker-down",
  "image-missing",
  "invalid-input",
  "start-failed",
  "command-failed",
] as const;
export type ComputerFailureCode = (typeof COMPUTER_FAILURE_CODES)[number];

export class ComputerFailed extends Schema.TaggedError<ComputerFailed>()("ComputerFailed", {
  code: Schema.Literals(COMPUTER_FAILURE_CODES),
  message: Schema.String,
}) {}

export interface RunningComputer {
  agentId: string;
  name: string;
  started: boolean;
}

export interface ComputerScreenshot {
  jpeg: Uint8Array;
  width: number;
  height: number;
}

export interface ClickInput {
  x: number;
  y: number;
  button: LinuxComputerMouseButton;
  double: boolean;
}

export interface ScrollInput {
  x: number;
  y: number;
  direction: LinuxComputerScrollDirection;
  amount: number;
}

export interface DragInput {
  startX: number;
  startY: number;
  endX: number;
  endY: number;
}

export interface ShellInput {
  command: string;
  timeoutSeconds: number;
  background: boolean;
}

export type ShellResult =
  | { kind: "finished"; exitCode: number; output: string; timedOut: boolean }
  | { kind: "background"; job: string; pid: string | null; log: string; exitFile: string };

export interface ComputerStatus {
  state: LinuxComputerState;
  error: string | null;
}

export interface RemoveComputerOptions {
  volume: boolean;
}

export interface ComputerRuntimeShape {
  docker(): Effect.Effect<DockerState>;
  ensure(agentId: string): Effect.Effect<RunningComputer, ComputerFailed>;
  screenshot(agentId: string): Effect.Effect<ComputerScreenshot, ComputerFailed>;
  click(agentId: string, input: ClickInput): Effect.Effect<void, ComputerFailed>;
  type(agentId: string, text: string): Effect.Effect<void, ComputerFailed>;
  key(agentId: string, keys: string): Effect.Effect<void, ComputerFailed>;
  scroll(agentId: string, input: ScrollInput): Effect.Effect<void, ComputerFailed>;
  drag(agentId: string, input: DragInput): Effect.Effect<void, ComputerFailed>;
  openBrowser(agentId: string, url: string): Effect.Effect<void, ComputerFailed>;
  shell(agentId: string, input: ShellInput): Effect.Effect<ShellResult, ComputerFailed>;
  hibernate(agentId: string): Effect.Effect<void, ComputerFailed>;
  status(agentId: string): Effect.Effect<ComputerStatus>;
  remove(agentId: string, options: RemoveComputerOptions): Effect.Effect<void, ComputerFailed>;
  running(): Effect.Effect<string[], ComputerFailed>;
  stopAll(): Effect.Effect<void, ComputerFailed>;
}

export class ComputerRuntime extends Context.Service<ComputerRuntime, ComputerRuntimeShape>()(
  "marion/backend/ComputerRuntime",
) {}
