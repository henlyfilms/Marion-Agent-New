import { onPreviewLoading } from "@marion/ui/features/conversation/preview-loading";
import { prefersReducedMotion } from "@marion/ui/utils";
import { createEffect, createSignal, flush, onCleanup, untrack } from "solid-js";

const VIEW_SWAP_TYPE = "view-swap";
const READY_LIMIT_MS = 260;
const FRAME_COLUMNS_PROPERTY = "grid-template-columns";

export type ViewSwapArea = "chat" | "page";
type ViewSwapHost = (area: ViewSwapArea) => HTMLElement | undefined;
type Apply = () => void;

interface ScopedTransition {
  ready: Promise<unknown>;
  finished: Promise<unknown>;
  skipTransition: () => void;
}

interface ScopedTransitionHost extends Partial<HTMLElement> {
  startViewTransition?: (options: { types: string[]; update: () => Promise<void> }) => ScopedTransition;
}

const hosts: ViewSwapHost[] = [];
let queued: Apply[] | null = null;
let applying = 0;
let updating = 0;
let running: ScopedTransition | null = null;
let holds: Promise<unknown>[] = [];

export function bindViewSwapHost(host: ViewSwapHost): () => void {
  hosts.push(host);
  return () => {
    const index = hosts.lastIndexOf(host);
    if (index >= 0) hosts.splice(index, 1);
  };
}

export function holdViewSwap(ready: Promise<unknown>): void {
  if (applying > 0 || updating > 0) holds.push(ready.catch(() => undefined));
}

onPreviewLoading(holdViewSwap);

function runApply(tasks: readonly Apply[]): void {
  applying += 1;
  try {
    for (const task of tasks) task();
    flush();
  } finally {
    applying -= 1;
  }
}

function finishFrameMoves(element: HTMLElement): void {
  if (typeof CSSTransition === "undefined") return;
  for (const animation of element.ownerDocument.getAnimations()) {
    if (!(animation instanceof CSSTransition) || animation.transitionProperty !== FRAME_COLUMNS_PROPERTY) continue;
    const target = animation.effect instanceof KeyframeEffect ? animation.effect.target : null;
    if (target?.contains(element) || (target && element.contains(target))) animation.finish();
  }
}

async function settleHolds(): Promise<void> {
  if (holds.length === 0) return;
  let late = false;
  const limit = new Promise<void>((resolve) =>
    setTimeout(() => {
      late = true;
      resolve();
    }, READY_LIMIT_MS),
  );
  while (holds.length > 0 && !late) {
    const waiting = holds;
    holds = [];
    await Promise.race([Promise.all(waiting), limit]);
    flush();
  }
  holds = [];
}

export function swapView(apply: Apply, area: ViewSwapArea | HTMLElement = "chat"): void {
  if (applying > 0) {
    apply();
    return;
  }
  if (queued) {
    queued.push(apply);
    return;
  }
  const element = area instanceof HTMLElement ? area : hosts.at(-1)?.(area);
  const scoped: ScopedTransitionHost | undefined = element;
  if (!element || !scoped?.startViewTransition || document.visibilityState !== "visible" || prefersReducedMotion()) {
    apply();
    return;
  }
  running?.skipTransition();
  const tasks = [apply];
  queued = tasks;
  const transition = scoped.startViewTransition({
    types: [VIEW_SWAP_TYPE],
    update: async () => {
      queued = null;
      holds = [];
      updating += 1;
      try {
        runApply(tasks);
        if (area === "page") finishFrameMoves(element);
        await settleHolds();
      } finally {
        updating -= 1;
      }
    },
  });
  running = transition;
  transition.ready.catch(() => undefined);
  void transition.finished
    .catch(() => undefined)
    .finally(() => {
      if (running === transition) running = null;
    });
}

export function createShownView<T>(options: {
  target: () => T;
  same: (left: T, right: T) => boolean;
  area: (from: T, to: T) => ViewSwapArea | null;
  prepare?: (to: T) => Promise<unknown> | undefined;
}): () => T {
  const [shown, setShown] = createSignal<{ value: T }>({ value: untrack(options.target) });
  let request = 0;
  onCleanup(() => {
    request += 1;
  });
  createEffect(
    () => options.target(),
    (next: T) => {
      const id = ++request;
      const current = untrack(shown).value;
      if (options.same(current, next)) return;
      const show = () => {
        if (id === request) setShown({ value: next });
      };
      const area = options.area(current, next);
      const swap = () => {
        if (id !== request) return;
        if (area === null) show();
        else swapView(show, area);
      };
      const preparing = options.prepare?.(next);
      if (preparing) void preparing.then(swap, swap);
      else swap();
    },
    { defer: true },
  );
  return () => shown().value;
}
