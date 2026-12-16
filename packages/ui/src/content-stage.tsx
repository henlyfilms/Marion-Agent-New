import type { JSX } from "@solidjs/web";
import { createContentFlow, createContentSwap } from "./content-motion";
import { cx } from "./utils";
import "./content-stage.css";

export function ContentSwap(props: { view: string; class?: string | undefined; children: JSX.Element }) {
  let stage: HTMLDivElement | undefined;
  createContentSwap(
    () => props.view,
    () => stage,
  );
  return (
    <div ref={stage} class={cx("content-swap", props.class)}>
      {props.children}
    </div>
  );
}

export function ContentFlow(props: { class: string; busy?: boolean | undefined; children: JSX.Element }) {
  let stage: HTMLDivElement | undefined;
  createContentFlow(() => stage);
  return (
    <div ref={stage} class={props.class} aria-busy={props.busy ? "true" : undefined}>
      {props.children}
    </div>
  );
}
