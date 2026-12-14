import { ThreadId } from "@marion-code/contracts";

export const OBSERVED_SESSION_THREAD_PREFIX = "marion-agent:";

export const observedSessionThreadId = (providerInstanceId: string, providerSessionId: string) =>
  ThreadId.make(`${OBSERVED_SESSION_THREAD_PREFIX}${providerInstanceId}:${providerSessionId}`);

export const isObservedSessionThread = (threadId: string): boolean =>
  threadId.startsWith(OBSERVED_SESSION_THREAD_PREFIX);
