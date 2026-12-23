import { replaceEqualDeep } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { startHostPoll, type HostPoll } from "~/lib/hostPoll";
import { isShownByMarionAgent, subscribeShownByMarionAgent } from "~/lib/marionAgentHostBridge";

interface HostPollState<Value> {
  readonly data: Value | null;
  readonly error: string | null;
}

export function isPageShown(): boolean {
  return document.visibilityState === "visible" && isShownByMarionAgent();
}

export function subscribePageShown(listener: () => void): () => void {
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
  initial = null,
  key = null,
}: {
  readonly load: () => Promise<Value>;
  readonly everyMs: number;
  /** Another key reads again at once. */
  readonly key?: string | null;
  /** A value from an earlier visit. The page shows it at once and reads again. */
  readonly initial?: Value | null;
}): HostPollState<Value> & { readonly refresh: () => void } {
  const [state, setState] = useState<HostPollState<Value>>({
    data: initial,
    error: null,
  });
  const poll = useRef<HostPoll | null>(null);
  const loadLatest = useEffectEvent(load);
  const receive = useEffectEvent((value: Value) => {
    setState((current) => {
      const data = replaceEqualDeep(current.data, value);
      return data === current.data && current.error === null ? current : { data, error: null };
    });
  });

  useEffect(() => {
    const started = startHostPoll<Value>({
      load: () => loadLatest(),
      everyMs,
      isActive: isPageShown,
      subscribeActive: subscribePageShown,
      onValue: receive,
      onError: (error) =>
        setState((current) => ({
          data: current.data,
          error: error instanceof Error ? error.message : String(error),
        })),
    });
    poll.current = started;
    return () => {
      started.stop();
      poll.current = null;
    };
  }, [everyMs, key]);

  return { ...state, refresh: () => poll.current?.refresh() };
}
