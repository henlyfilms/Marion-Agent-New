import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, omit } from "solid-js";

const TABBABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex], [contenteditable="true"]';
const OUTSIDE_LAYERS =
  '[role="listbox"], [role="menu"], [role="dialog"], [role="alertdialog"], [role="tooltip"], [data-sonner-toaster]';

function tabbables(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (element) => element.tabIndex >= 0 && element.closest("[inert]") === null && element.getClientRects().length > 0,
  );
}

function inOwnLayer(container: HTMLElement, target: Element): boolean {
  if (container.contains(target)) return true;
  const layer = target.closest(OUTSIDE_LAYERS);
  return layer !== null && !layer.contains(container);
}

function trapFocus(container: HTMLElement): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Tab" || event.defaultPrevented) return;
    const active = document.activeElement;
    if (active instanceof Element && !container.contains(active) && inOwnLayer(container, active)) return;
    const stops = tabbables(container);
    const first = stops[0];
    const last = stops.at(-1);
    if (!first || !last) {
      event.preventDefault();
      container.focus({ preventScroll: true });
      return;
    }
    const outside = !(active instanceof Element) || !container.contains(active);
    if (event.shiftKey && (outside || active === first)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (outside || active === last)) {
      event.preventDefault();
      first.focus();
    }
  };
  const onFocusIn = (event: FocusEvent) => {
    const target = event.target;
    if (!(target instanceof Element) || inOwnLayer(container, target)) return;
    const from = event.relatedTarget;
    const back = from instanceof HTMLElement && container.contains(from) ? from : tabbables(container)[0];
    (back ?? container).focus({ preventScroll: true });
  };
  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("focusin", onFocusIn);
  return () => {
    document.removeEventListener("keydown", onKeyDown);
    document.removeEventListener("focusin", onFocusIn);
  };
}

export interface InlineDialogProps extends JSX.HTMLAttributes<HTMLElement> {
  labelledBy: string;
  ref?: (element: HTMLElement) => void;
}

export function InlineDialog(props: InlineDialogProps): JSX.Element {
  const [element, setElement] = createSignal<HTMLElement | undefined>();
  createEffect(element, (node) => (node ? trapFocus(node) : undefined));
  const others = omit(props, "ref", "labelledBy");
  return (
    <section
      ref={[setElement, props.ref]}
      role="dialog"
      aria-modal="true"
      aria-labelledby={props.labelledBy}
      tabindex={-1}
      {...others}
    />
  );
}
