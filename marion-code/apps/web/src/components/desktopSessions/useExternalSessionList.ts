import { useEffect, useSyncExternalStore } from "react";

import { externalSessionList, type ExternalSessionListState } from "~/lib/externalSessionList";
import { startHostPoll } from "~/lib/hostPoll";

import { isPageShown, subscribePageShown } from "./useHostPoll";

const ignore = () => undefined;

export function useExternalSessionList({
  everyMs,
  enabled = true,
}: {
  readonly everyMs: number;
  readonly enabled?: boolean;
}): ExternalSessionListState & { readonly refresh: () => void } {
  const state = useSyncExternalStore(
    externalSessionList.subscribe,
    externalSessionList.read,
    externalSessionList.read,
  );
  useEffect(() => {
    if (!enabled) return;
    const poll = startHostPoll({
      load: externalSessionList.refresh,
      everyMs,
      isActive: isPageShown,
      subscribeActive: subscribePageShown,
      onValue: ignore,
      onError: ignore,
    });
    return poll.stop;
  }, [enabled, everyMs]);
  return { ...state, refresh: () => void externalSessionList.refresh() };
}
