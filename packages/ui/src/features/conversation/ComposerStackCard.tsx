import type { JSX } from "@solidjs/web";
import { type Accessor, createEffect, createMemo, createSignal, Show } from "solid-js";

const CLOSE_FALLBACK_MS = 400;

export function ComposerStackCard<T>(props: {
  when: T | false | null | undefined;
  children: (value: Accessor<NonNullable<T>>) => JSX.Element;
}) {
  const open = () => Boolean(props.when);
  const last = createMemo<T | false | null | undefined>((previous) => props.when || previous);
  const [closed, setClosed] = createSignal(true);
  let card: HTMLDivElement | undefined;
  createEffect(open, (isOpen) => {
    if (isOpen) {
      setClosed(false);
      return;
    }
    if (!card?.getAnimations?.().length) {
      setClosed(true);
      return;
    }
    const timer = window.setTimeout(() => setClosed(true), CLOSE_FALLBACK_MS);
    return () => window.clearTimeout(timer);
  });
  return (
    <Show when={open() || !closed() ? last() : undefined}>
      {(value) => (
        <div
          ref={(element) => (card = element)}
          class="composer-stack-card"
          data-open={open() ? "true" : "false"}
          aria-hidden={open() ? undefined : "true"}
          inert={open() ? undefined : true}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget && event.propertyName === "grid-template-rows" && !open()) {
              setClosed(true);
            }
          }}
        >
          <div class="composer-stack-card-inner">{props.children(value)}</div>
        </div>
      )}
    </Show>
  );
}
