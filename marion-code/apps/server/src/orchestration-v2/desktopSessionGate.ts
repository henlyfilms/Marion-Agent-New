import { type OrchestrationV2ProviderThread, type ThreadId } from "@marion-code/contracts";
import * as HostProcess from "@marion-code/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import * as NativeSessionHold from "./nativeSessionHold.ts";

export const DESKTOP_THREAD_PREFIX = "desktop-session:";

export const isDesktopSessionThread = (threadId: string): boolean =>
  threadId.startsWith(DESKTOP_THREAD_PREFIX);

export type DesktopGateState = "free" | "open" | "working" | "unknown";

export interface DesktopGateInput {
  readonly threadId: ThreadId;
  readonly providerThread:
    | Pick<OrchestrationV2ProviderThread, "driver" | "nativeThreadRef">
    | undefined;
}

export interface DesktopSessionGateShape {
  readonly claim: (input: DesktopGateInput) => Effect.Effect<DesktopGateState>;
}

export class DesktopSessionGate extends Context.Reference<DesktopSessionGateShape>(
  "marion-code/orchestration-v2/DesktopSessionGate",
  { defaultValue: () => ({ claim: () => Effect.succeed("free" as const) }) },
) {}

export function isDescendant(
  pid: number,
  ancestor: number,
  parents: ReadonlyMap<number, number>,
): boolean {
  const seen = new Set<number>();
  let current: number | undefined = pid;
  while (current !== undefined && !seen.has(current)) {
    if (current === ancestor) return true;
    seen.add(current);
    current = parents.get(current);
  }
  return false;
}

export function parseParents(output: string): ReadonlyMap<number, number> {
  return new Map(
    output.split("\n").flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s*$/u.exec(line);
      return match ? [[Number(match[1]), Number(match[2])] as const] : [];
    }),
  );
}

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const holds = yield* NativeSessionHold.NativeSessionHolds;
  const environment = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const folder = (value: string | undefined, name: string) =>
    path.resolve(value?.trim() || path.join(home, name));

  const run = (command: string, args: ReadonlyArray<string>) =>
    runner.run({ command, args, timeout: "5 seconds" });

  const codexState = Effect.fn("DesktopSessionGate.codex")(function* (nativeId: string) {
    const lock = path.join(
      folder(environment.CODEX_HOME, ".codex"),
      "thread-writer-locks",
      `${nativeId}.lock`,
    );
    if (!(yield* fs.exists(lock))) return "free" as const;
    const { stdout } = yield* run("lsof", ["-t", "--", yield* fs.realPath(lock)]);
    const holders = stdout
      .split("\n")
      .map(Number)
      .filter((pid) => pid > 0);
    if (holders.length === 0) return "free" as const;
    const parents = parseParents((yield* run("ps", ["-axo", "pid=,ppid="])).stdout);
    return holders.every((pid) => isDescendant(pid, process.pid, parents))
      ? ("free" as const)
      : ("open" as const);
  });

  const claudeState = (nativeId: string) =>
    holds
      .release({
        configDirectory: folder(environment.CLAUDE_CONFIG_DIR, ".claude"),
        sessionId: nativeId,
      })
      .pipe(Effect.map(({ status }) => (status === "releasable" ? ("open" as const) : status)));

  const claim: DesktopSessionGateShape["claim"] = Effect.fn("DesktopSessionGate.claim")(function* ({
    threadId,
    providerThread,
  }) {
    const nativeId = providerThread?.nativeThreadRef?.nativeId;
    if (!isDesktopSessionThread(threadId) || nativeId == null) return "free";
    if (providerThread?.driver === "claudeAgent") return yield* claudeState(nativeId);
    if (providerThread?.driver !== "codex") return "unknown";
    return yield* codexState(nativeId).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not tell if ChatGPT has this thread open.", { cause }).pipe(
          Effect.as("unknown" as const),
        ),
      ),
    );
  });

  return { claim } satisfies DesktopSessionGateShape;
});

export const layer = Layer.effect(DesktopSessionGate, make).pipe(
  Layer.provide(NativeSessionHold.layer),
);
