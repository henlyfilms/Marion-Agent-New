import { constants } from "node:os";
import { isDynamicRecord, isNonNegativeInteger, isString } from "@marion/contracts/runtime-values";

export const PROCESS_LAUNCHER_STOP_GRACE_MS = 1_000;
export const PROCESS_LAUNCHER_START_DEADLINE_MS = 10_000;

export type ProcessLauncherRequest =
  | { readonly kind: "shutdown" }
  | { readonly kind: "resume"; readonly id: number; readonly stream: "stdout" | "stderr" }
  | {
      readonly kind: "spawn";
      readonly id: number;
      readonly command: string;
      readonly args: readonly string[];
      readonly cwd: string | undefined;
      readonly env: Readonly<Record<string, string>>;
    }
  | { readonly kind: "stdin"; readonly id: number; readonly data: Uint8Array }
  | { readonly kind: "stdin-end"; readonly id: number }
  | { readonly kind: "kill"; readonly id: number; readonly signal: NodeJS.Signals };

export type ProcessLauncherEvent =
  | { readonly kind: "spawned"; readonly id: number; readonly pid: number }
  | { readonly kind: "ready" }
  | { readonly kind: "stdout"; readonly id: number; readonly data: Uint8Array }
  | { readonly kind: "stderr"; readonly id: number; readonly data: Uint8Array }
  | {
      readonly kind: "error";
      readonly id: number;
      readonly message: string;
      readonly code: string | null;
      readonly spawnFailed: boolean;
    }
  | {
      readonly kind: "exit";
      readonly id: number;
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
    };

export function isProcessLauncherRequest(value: unknown): value is ProcessLauncherRequest {
  if (!isDynamicRecord(value)) return false;
  if (value.kind === "shutdown") return true;
  if (!isNonNegativeInteger(value.id)) return false;
  switch (value.kind) {
    case "spawn":
      return (
        isString(value.command) &&
        Array.isArray(value.args) &&
        value.args.every(isString) &&
        (value.cwd === undefined || isString(value.cwd)) &&
        isDynamicRecord(value.env) &&
        Object.values(value.env).every(isString)
      );
    case "resume":
      return value.stream === "stdout" || value.stream === "stderr";
    case "stdin":
      return value.data instanceof Uint8Array;
    case "stdin-end":
      return true;
    case "kill":
      return isString(value.signal) && Object.hasOwn(constants.signals, value.signal);
    default:
      return false;
  }
}
