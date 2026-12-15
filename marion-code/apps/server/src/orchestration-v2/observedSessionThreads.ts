import { ThreadId } from "@marion-code/contracts";
import * as Context from "effect/Context";

export const OBSERVED_SESSION_THREAD_PREFIX = "marion-agent:";
export const OBSERVED_SESSION_HOST_RUN_FRESH_MS = 30_000;
const MAX_TRACKED_HOST_RUNS = 256;

export const observedSessionThreadId = (providerInstanceId: string, providerSessionId: string) =>
  ThreadId.make(`${OBSERVED_SESSION_THREAD_PREFIX}${providerInstanceId}:${providerSessionId}`);

export const isObservedSessionThread = (threadId: string): boolean =>
  threadId.startsWith(OBSERVED_SESSION_THREAD_PREFIX);

export interface ObservedSessionActivityShape {
  readonly record: (threadId: ThreadId, state: "running" | "finished", atMs: number) => void;
  readonly hostRunning: (threadId: ThreadId, nowMs: number) => boolean;
}

export const makeObservedSessionActivity = (): ObservedSessionActivityShape => {
  const runningSeenAt = new Map<ThreadId, number>();
  return {
    record: (threadId, state, atMs) => {
      runningSeenAt.delete(threadId);
      if (state !== "running") return;
      if (runningSeenAt.size >= MAX_TRACKED_HOST_RUNS) {
        const oldest = runningSeenAt.keys().next();
        if (oldest.done !== true) runningSeenAt.delete(oldest.value);
      }
      runningSeenAt.set(threadId, atMs);
    },
    hostRunning: (threadId, nowMs) => {
      const seenAt = runningSeenAt.get(threadId);
      return seenAt !== undefined && nowMs - seenAt <= OBSERVED_SESSION_HOST_RUN_FRESH_MS;
    },
  };
};

export class ObservedSessionActivity extends Context.Reference<ObservedSessionActivityShape>(
  "marion-code/orchestration-v2/ObservedSessionActivity",
  { defaultValue: makeObservedSessionActivity },
) {}
