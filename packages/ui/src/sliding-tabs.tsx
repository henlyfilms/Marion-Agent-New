import { useTabsContext } from "@kobalte/core/tabs";
import type { ComponentProps, JSX } from "@solidjs/web";
import { createEffect, createSignal, omit, onCleanup, onSettled } from "solid-js";
import { Tabs } from "./complex";
import { cx } from "./utils";

const TAB_STOP =
  ":is(a[href], button, input, select, textarea, iframe, [contenteditable='true'], [tabindex]):not([tabindex='-1'], :disabled, [type='hidden'])";

type SlidingTabsRootProps = ComponentProps<typeof Tabs.Root>;
type SlidingTabsListProps = ComponentProps<typeof Tabs.List>;
type SlidingTabsTriggerProps = ComponentProps<typeof Tabs.Trigger>;
type SlidingTabsContentProps = ComponentProps<typeof Tabs.Content>;
type SlidingTabsContentSlotProps = JSX.HTMLAttributes<HTMLDivElement>;

function SlidingTabsRoot(props: SlidingTabsRootProps) {
  const others = omit(props, "activationMode", "orientation");
  return <Tabs.Root {...others} activationMode={props.activationMode ?? "automatic"} orientation="horizontal" />;
}

function SlidingTabsPill() {
  const context = useTabsContext();
  let pill: HTMLDivElement | undefined;
  let readyFrame: number | undefined;
  let settleFrame: number | undefined;
  let disposed = false;

  const place = (instant: boolean, tab = context.selectedTab()) => {
    if (!pill || !tab) return;
    if (instant) {
      pill.setAttribute("data-resizing", "");
      if (settleFrame !== undefined) window.cancelAnimationFrame(settleFrame);
      settleFrame = window.requestAnimationFrame(() => {
        settleFrame = undefined;
        pill?.removeAttribute("data-resizing");
      });
    }
    pill.style.transform = `translateX(${tab.offsetLeft}px)`;
    pill.style.width = `${tab.offsetWidth}px`;
  };

  const resize = new ResizeObserver(() => {
    place(true);
    readyFrame ??= window.requestAnimationFrame(() => pill?.removeAttribute("data-initializing"));
  });
  const observeTabs = (list: Element) => {
    resize.disconnect();
    resize.observe(list);
    for (const child of list.children) {
      if (child !== pill) resize.observe(child);
    }
  };
  const mutation = new MutationObserver((records) => {
    const list = records[0]?.target;
    if (list instanceof Element) observeTabs(list);
    place(true);
  });

  createEffect(
    () => context.selectedTab(),
    (tab) => {
      if (tab && readyFrame !== undefined) place(false, tab);
    },
  );

  queueMicrotask(() => {
    if (disposed) return;
    const list = pill?.parentElement;
    if (!list) return;
    observeTabs(list);
    mutation.observe(list, { childList: true });
  });

  onCleanup(() => {
    disposed = true;
    resize.disconnect();
    mutation.disconnect();
    if (readyFrame !== undefined) window.cancelAnimationFrame(readyFrame);
    if (settleFrame !== undefined) window.cancelAnimationFrame(settleFrame);
  });

  return (
    <div
      ref={pill}
      role="presentation"
      class="ui-sliding-tabs-pill"
      data-orientation={context.orientation()}
      data-initializing=""
    />
  );
}

function SlidingTabsList(props: SlidingTabsListProps) {
  const others = omit(props, "class", "children");

  return (
    <Tabs.List {...others} class={cx("ui-sliding-tabs", props.class)}>
      <SlidingTabsPill />
      {props.children}
    </Tabs.List>
  );
}

function revealOnlyWithFocus(trigger: HTMLElement) {
  const reveal = trigger.scrollIntoView.bind(trigger);
  trigger.scrollIntoView = (options) => {
    if (trigger.parentElement?.contains(document.activeElement)) reveal(options);
  };
}

function SlidingTabsTrigger(props: SlidingTabsTriggerProps) {
  return <Tabs.Trigger {...props} ref={revealOnlyWithFocus} class={cx("ui-sliding-tabs-trigger", props.class)} />;
}

function SlidingTabsContentSlot(props: SlidingTabsContentSlotProps) {
  const others = omit(props, "class", "children");
  return (
    <div {...others} class={cx("ui-sliding-tabs-content-slot", props.class)}>
      {props.children}
    </div>
  );
}

function SlidingTabsContent(props: SlidingTabsContentProps) {
  const context = useTabsContext();
  const others = omit(props, "class", "forceMount", "id", "value", "aria-hidden", "inert", "ref");
  const [holdsControl, setHoldsControl] = createSignal(false);
  const id = () => props.id ?? context.generateContentId(props.value);
  const isSelected = () => context.listState().selectedKey() === props.value;
  let panel: HTMLDivElement | undefined;

  createEffect(
    () => [props.value, id()] as const,
    ([value, contentId]) => {
      context.contentIdsMap().set(value, contentId);
    },
  );
  onSettled(() => {
    const element = panel;
    if (!element) return;
    const check = () => setHoldsControl(element.querySelector(TAB_STOP) !== null);
    const observer = new MutationObserver(check);
    observer.observe(element, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["tabindex", "disabled"],
    });
    check();
    return () => observer.disconnect();
  });

  return (
    <div
      {...others}
      ref={[props.ref, (element) => (panel = element)]}
      id={id()}
      role="tabpanel"
      tabindex={holdsControl() ? undefined : 0}
      class={cx("ui-sliding-tabs-content", props.class)}
      aria-labelledby={context.triggerIdsMap().get(props.value)}
      aria-hidden={isSelected() ? undefined : "true"}
      inert={isSelected() ? undefined : true}
      data-orientation={context.orientation()}
      data-selected={isSelected() ? "" : undefined}
    />
  );
}

export const SlidingTabs = {
  Root: SlidingTabsRoot,
  List: SlidingTabsList,
  Trigger: SlidingTabsTrigger,
  ContentSlot: SlidingTabsContentSlot,
  Content: SlidingTabsContent,
};
