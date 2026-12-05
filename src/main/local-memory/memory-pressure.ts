import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import type { MemoryPressureLevel } from "@marion/contracts/ipc";
import { Effect } from "effect";

const SYSCTL_TIMEOUT_MS = 2_000;
const DARWIN_PRESSURE_KEY = "kern.memorystatus_vm_pressure_level";
const LINUX_PRESSURE_FILE = "/proc/pressure/memory";
const LINUX_WARNING_SOME_AVG10 = 10;
const LINUX_CRITICAL_SOME_AVG10 = 40;
const LINUX_CRITICAL_FULL_AVG10 = 10;

export type MemoryPressureReader = () => Effect.Effect<MemoryPressureLevel | null>;

export function memoryPressureReader(platform: NodeJS.Platform): MemoryPressureReader {
  if (platform === "darwin") return () => readDarwinPressure;
  if (platform === "linux") return () => readLinuxPressure;
  return () => Effect.succeed(null);
}

export function darwinPressureLevel(text: string): MemoryPressureLevel | null {
  const level = Number(text.trim());
  if (level === 1) return "normal";
  if (level === 2) return "warning";
  if (level === 4) return "critical";
  return null;
}

export function linuxPressureLevel(text: string): MemoryPressureLevel | null {
  const average = (kind: "some" | "full"): number | null => {
    const match = new RegExp(`^${kind} avg10=(\\d+(?:\\.\\d+)?)`, "mu").exec(text);
    return match?.[1] === undefined ? null : Number(match[1]);
  };
  const some = average("some");
  if (some === null) return null;
  const full = average("full") ?? 0;
  if (some >= LINUX_CRITICAL_SOME_AVG10 || full >= LINUX_CRITICAL_FULL_AVG10) return "critical";
  if (some >= LINUX_WARNING_SOME_AVG10) return "warning";
  return "normal";
}

const readDarwinPressure = Effect.callback<string, Error>((resume) => {
  const child = execFile(
    "sysctl",
    ["-n", DARWIN_PRESSURE_KEY],
    { encoding: "utf8", timeout: SYSCTL_TIMEOUT_MS },
    (error, stdout) => {
      resume(error ? Effect.fail(error) : Effect.succeed(stdout));
    },
  );
  return Effect.sync(() => {
    child.kill();
  });
}).pipe(
  Effect.map(darwinPressureLevel),
  Effect.catch(() => Effect.succeed(null)),
);

const readLinuxPressure = Effect.tryPromise(() => readFile(LINUX_PRESSURE_FILE, "utf8")).pipe(
  Effect.map(linuxPressureLevel),
  Effect.catch(() => Effect.succeed(null)),
);
