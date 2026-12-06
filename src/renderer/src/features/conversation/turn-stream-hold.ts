import type { AgentMessage } from "@marion/ui/data";
import { createEffect, createSignal, onCleanup, untrack } from "solid-js";

const STALE_STREAM_MS = 3_000;
export const QUIET_STREAM_RELEASE_MS = 6_000;

export function heldWhileWritten(message: AgentMessage): boolean {
  return (
    message.author === "agent" &&
    message.streaming === true &&
    message.kind === "text" &&
    !message.imageGeneration &&
    !message.videoGeneration
  );
}

export function createTurnStreamHold(
  activeTurnId: () => string | null | undefined,
): (message: AgentMessage) => boolean {
  const [endingTurnIds, setEndingTurnIds] = createSignal<ReadonlySet<string>>(new Set<string>());
  const endingTimers = new Set<ReturnType<typeof setTimeout>>();
  let lastTurnId = untrack(activeTurnId) ?? undefined;
  createEffect(activeTurnId, (turnId) => {
    const ended = lastTurnId;
    lastTurnId = turnId ?? undefined;
    if (!ended || ended === turnId) return;
    setEndingTurnIds((ids) => new Set(ids).add(ended));
    const timer = setTimeout(() => {
      endingTimers.delete(timer);
      setEndingTurnIds((ids) => new Set([...ids].filter((id) => id !== ended)));
    }, STALE_STREAM_MS);
    endingTimers.add(timer);
  });
  const quiet = createQuietStreamRelease();
  onCleanup(() => {
    for (const timer of endingTimers) clearTimeout(timer);
    quiet.dispose();
  });
  return (message) =>
    heldWhileWritten(message) &&
    (message.turnId === undefined
      ? Boolean(activeTurnId()) || endingTurnIds().size > 0
      : message.turnId === activeTurnId() || endingTurnIds().has(message.turnId)) &&
    !quiet.released(message);
}

export function createQuietStreamRelease(now: () => number = Date.now) {
  const [tick, setTick] = createSignal(0);
  const seen = new Map<string, { length: number; at: number }>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wake = (delay: number) => {
    if (timer !== undefined) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        setTick((value) => value + 1);
      },
      Math.max(0, delay),
    );
  };
  return {
    released(message: AgentMessage): boolean {
      tick();
      const at = now();
      const length = message.body.length;
      const last = seen.get(message.id);
      if (!last || last.length !== length) {
        seen.set(message.id, { length, at });
        wake(QUIET_STREAM_RELEASE_MS);
        return false;
      }
      const quietFor = at - last.at;
      if (length > 0 && quietFor >= QUIET_STREAM_RELEASE_MS) return true;
      wake(QUIET_STREAM_RELEASE_MS - quietFor);
      return false;
    },
    dispose(): void {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      seen.clear();
    },
  };
}
