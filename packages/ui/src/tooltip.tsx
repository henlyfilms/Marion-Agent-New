import type { TooltipRootOptions } from "@kobalte/core/tooltip";
import type { JSX } from "@solidjs/web";
import { createContext, createSignal, useContext } from "solid-js";
import { Tooltip } from "./complex";
import { useMenuMotion, whenPlaced } from "./menu-motion";
import { hidesAfterPress, keepPointerInHost } from "./tooltip-pointer";
import { cx } from "./utils";

type Side = "top" | "right" | "bottom" | "left";

const TriggerContext = createContext<((element: HTMLElement) => void) | null>(null);

const OPEN_POPUP = '[aria-haspopup][aria-expanded="true"]';

function popupIsOpen(trigger: HTMLElement): boolean {
  return trigger.matches(OPEN_POPUP) || trigger.querySelector(OPEN_POPUP) !== null;
}

function wantsLabel(trigger: HTMLElement | undefined): boolean {
  if (!trigger) return true;
  return !popupIsOpen(trigger) && (trigger.matches(":hover") || trigger.matches(":focus-visible"));
}

export interface LabelTooltipProps {
  content: JSX.Element;
  placement?: TooltipRootOptions["placement"];
  class?: string;
  disabled?: boolean;
  passThrough?: boolean;
  children: JSX.Element;
}

export function LabelTooltip(props: LabelTooltipProps): JSX.Element {
  const [open, setOpen] = createSignal(false);
  const [side, setSide] = createSignal<Side>("top");
  let trigger: HTMLElement | undefined;
  let pressed = () => false;
  const watchPointer = keepPointerInHost(() => open());
  return (
    <TriggerContext
      value={(element) => {
        trigger = element;
        pressed = hidesAfterPress(element, () => setOpen(false));
        watchPointer(element);
      }}
    >
      <Tooltip.Root
        open={open()}
        onOpenChange={(next) => setOpen(next && !pressed() && wantsLabel(trigger))}
        onCurrentPlacementChange={(placement) => {
          const [current = "top"] = placement.split("-");
          if (current === "top" || current === "right" || current === "bottom" || current === "left") {
            setSide(current);
          }
        }}
        placement={props.placement ?? "top"}
        gutter={8}
        openDelay={250}
        closeDelay={75}
        disabled={props.disabled ?? false}
        ignoreSafeArea={props.passThrough ?? false}
      >
        {props.children}
        <Tooltip.Portal>
          <LabelTooltipContent
            class={cx(props.passThrough && "ui-tooltip-pass-through", props.class)}
            side={side()}
            trigger={() => trigger}
          >
            {props.content}
          </LabelTooltipContent>
        </Tooltip.Portal>
      </Tooltip.Root>
    </TriggerContext>
  );
}

const ARROW_INSET_PX = 12;

function pointAt(content: HTMLElement, trigger: HTMLElement, side: Side): void {
  const box = content.getBoundingClientRect();
  const target = trigger.getBoundingClientRect();
  const sideways = side === "left" || side === "right";
  const length = sideways ? box.height : box.width;
  const center = sideways ? target.top + target.height / 2 - box.top : target.left + target.width / 2 - box.left;
  const inset = Math.min(ARROW_INSET_PX, length / 2);
  content.style.setProperty("--ui-tooltip-arrow", `${Math.max(inset, Math.min(length - inset, center))}px`);
}

function LabelTooltipContent(props: {
  class: string | undefined;
  side: Side;
  trigger: () => HTMLElement | undefined;
  children: JSX.Element;
}): JSX.Element {
  const motion = useMenuMotion();
  const aim = (element: HTMLElement) =>
    requestAnimationFrame(() =>
      whenPlaced(element, () => {
        const trigger = props.trigger();
        if (trigger) pointAt(element, trigger, props.side);
      }),
    );
  return (
    <Tooltip.Content ref={[motion, aim]} class={cx("ui-tooltip", props.class)} data-placement={props.side}>
      {props.children}
    </Tooltip.Content>
  );
}

export const LabelTooltipTrigger: typeof Tooltip.Trigger = (props) => {
  const register = useContext(TriggerContext);
  return (
    <Tooltip.Trigger
      {...props}
      ref={[
        props.ref,
        (element: HTMLElement) => {
          register?.(element);
        },
      ]}
    />
  );
};
