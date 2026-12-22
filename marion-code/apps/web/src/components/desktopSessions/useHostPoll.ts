import { replaceEqualDeep } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { startHostPoll, type HostPoll } from "~/lib/hostPoll";
import { isShownByMarionAgent, subscribeShownByMarionAgent } from "~/lib/marionAgentHostBridge";

interface HostPollState<Value> {
  readonly data: Value | null;
  readonly error: string | null;
  readonly failures: number;
}

function isPageShown(): boolean {
  return document.visibilityState === "visible" && isShownByMarionAgent();
}

function subscribePageShown(listener: () => void): () => void {
  const unsubscribe = subscribeShownByMarionAgent(listener);
  document.addEventListener("visibilitychange", listener);
  return () => {
    unsubscribe();
    document.removeEventListener("visibilitychange", listener);
  };
}

export function useHostPoll<Value>({
  load,
  everyMs,
  onValue,
}: {
  readonly load: () => Promise<Value>;
  readonly everyMs: number;
  readonly onValue?: (value: Value, startedAt: number) => void;
}): HostPollState<Value> & { readonly refresh: () => void } {
  const [state, setState] = useState<HostPollState<Value>>({
    data: null,
    error: null,
    failures: 0,
  });
  const poll = useRef<HostPoll | null>(null);
  const loadLatest = useEffectEvent(load);
  const receive = useEffectEvent((value: Value, startedAt: number) => {
    onValue?.(value, startedAt);
    setState((current) => {
      const data = replaceEqualDeep(current.data, value);
      return data === current.data && current.error === null
        ? current
        : { data, error: null, failures: 0 };
    });
  });

  useEffect(() => {
    const started = startHostPoll<Value>({
      load: () => loadLatest(),
      everyMs,
      isActive: isPageShown,
      subscribeActive: subscribePageShown,
      onValue: (value, startedAt) => receive(value, startedAt),
      onError: (error) =>
        setState((current) => ({
          data: current.data,
          error: error instanceof Error ? error.message : String(error),
          failures: current.failures + 1,
        })),
    });
    poll.current = started;
    return () => {
      started.stop();
      poll.current = null;
    };
  }, [everyMs]);

  return { ...state, refresh: () => poll.current?.refresh() };
}
