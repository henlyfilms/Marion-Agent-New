import { flush } from "solid-js";
import { measurePreviews } from "./preview-loading";

const WIDTH_PROPERTIES = new Set(["width", "padding-left", "padding-right", "grid-template-columns"]);
const TRAVELLING_ATTRIBUTE = "data-width-travel";
const ROW_WIDTH_PROPERTY = "--chat-travel-width";
const ROW_ALIGN_PROPERTY = "--chat-travel-align";
const LIVE_ROW_ATTRIBUTE = "data-travel-live";
const BEFORE_END_MS = 0.001;
const SMALLEST_GLIDE_PX = 0.5;
const CONTENT_DEPTH = 6;

interface ChatWidthTravelOptions {
  scrollElement: () => HTMLElement | undefined;
  listElement: () => HTMLElement | undefined;
  onSettledLayout: (scroll: HTMLElement) => void;
}

export interface ChatWidthTravel {
  travelling: () => boolean;
  dispose: () => void;
}

interface Travel {
  transitions: CSSTransition[];
  glides: Animation[];
}

function runningWidthTransitions(scroll: HTMLElement): CSSTransition[] {
  return document.getAnimations().filter((animation): animation is CSSTransition => {
    if (!(animation instanceof CSSTransition) || !WIDTH_PROPERTIES.has(animation.transitionProperty)) return false;
    if (animation.playState !== "running" || !(animation.effect instanceof KeyframeEffect)) return false;
    const target = animation.effect.target;
    return target !== null && !scroll.contains(target);
  });
}

function endOf(animation: Animation): number {
  return Number(animation.effect?.getComputedTiming().endTime ?? 0);
}

function rowsInView(scroll: HTMLElement, list: HTMLElement): HTMLElement[] {
  const view = scroll.getBoundingClientRect();
  return [...list.children].filter((row): row is HTMLElement => {
    if (!(row instanceof HTMLElement)) return false;
    const box = row.getBoundingClientRect();
    return box.bottom > view.top && box.top < view.bottom;
  });
}

function contentOf(row: HTMLElement): Element {
  const bubble = row.querySelector(".ui-bubble");
  if (bubble) return bubble;
  const { width } = row.getBoundingClientRect();
  let inner: Element = row;
  for (let depth = 0; depth < CONTENT_DEPTH && inner.firstElementChild; depth += 1) {
    inner = inner.firstElementChild;
    if (width - inner.getBoundingClientRect().width > 1) return inner;
  }
  return row;
}

interface RowPlace {
  top: number;
  height: number;
  width: number;
  left: number;
  inset: number;
}

function placeOf(row: HTMLElement): RowPlace {
  const outer = row.getBoundingClientRect();
  const { left } = contentOf(row).getBoundingClientRect();
  return { top: outer.top, height: outer.height, width: outer.width, left, inset: left - outer.left };
}

function alignmentBetween(before: RowPlace, after: RowPlace): number {
  const widened = before.width - after.width;
  return Math.abs(widened) > 1 ? Math.min(1, Math.max(0, (before.inset - after.inset) / widened)) : 0;
}

export function createChatWidthTravel(options: ChatWidthTravelOptions): ChatWidthTravel {
  let current: Travel | undefined;

  const release = (list: HTMLElement): void => {
    list.removeAttribute(TRAVELLING_ATTRIBUTE);
    list.style.removeProperty(ROW_WIDTH_PROPERTY);
    for (const row of list.children) {
      if (!(row instanceof HTMLElement)) continue;
      row.style.removeProperty(ROW_ALIGN_PROPERTY);
      row.removeAttribute(LIVE_ROW_ATTRIBUTE);
    }
  };

  const start = (scroll: HTMLElement, list: HTMLElement, transitions: CSSTransition[]): void => {
    const from = list.getBoundingClientRect().width;
    const rows = rowsInView(scroll, list);
    const before = new Map(rows.map((row) => [row, placeOf(row)]));
    const viewTop = scroll.getBoundingClientRect().top;
    for (const glide of current?.glides ?? []) glide.cancel();
    release(list);
    const times = transitions.map((transition) => transition.currentTime);
    for (const transition of transitions) transition.currentTime = Math.max(0, endOf(transition) - BEFORE_END_MS);
    const width = list.getBoundingClientRect().width;
    if (!current && Math.abs(width - from) < SMALLEST_GLIDE_PX) {
      transitions.forEach((transition, index) => {
        transition.currentTime = times[index] ?? 0;
      });
      return;
    }
    for (const [row, start] of before) {
      const own = row.querySelector(":scope > .message-entry") !== null;
      const end = placeOf(row);
      if (!own && end.height === start.height) row.setAttribute(LIVE_ROW_ATTRIBUTE, "");
      else row.style.setProperty(ROW_ALIGN_PROPERTY, `${alignmentBetween(start, end)}`);
    }
    list.style.setProperty(ROW_WIDTH_PROPERTY, `${width}px`);
    list.setAttribute(TRAVELLING_ATTRIBUTE, "");
    measurePreviews();
    flush();
    transitions.forEach((transition, index) => {
      transition.currentTime = times[index] ?? 0;
    });
    options.onSettledLayout(scroll);
    const longest = transitions.reduce((left, right) => (endOf(right) > endOf(left) ? right : left));
    const timing = longest.effect?.getTiming();
    const nowTop = scroll.getBoundingClientRect().top;
    const glides = rows.flatMap((row) => {
      const from = before.get(row);
      if (!from || !timing || !row.isConnected) return [];
      const down = from.top - viewTop - (row.getBoundingClientRect().top - nowTop);
      const across = from.left - contentOf(row).getBoundingClientRect().left;
      if (Math.abs(down) < SMALLEST_GLIDE_PX && Math.abs(across) < SMALLEST_GLIDE_PX) return [];
      const glide = row.animate(
        { translate: [`${across}px ${down}px`, "0 0"] },
        {
          duration: timing.duration ?? 0,
          delay: timing.delay ?? 0,
          easing: timing.easing ?? "linear",
          fill: "backwards",
        },
      );
      glide.currentTime = longest.currentTime;
      return [glide];
    });
    const travel: Travel = { transitions, glides };
    current = travel;
    void Promise.allSettled(transitions.map((transition) => transition.finished)).then(() => {
      if (current !== travel) return;
      current = undefined;
      release(list);
      options.onSettledLayout(scroll);
    });
  };

  const onRun = (event: TransitionEvent): void => {
    if (!WIDTH_PROPERTIES.has(event.propertyName)) return;
    const scroll = options.scrollElement();
    const list = options.listElement();
    if (!scroll || !list || scroll.offsetParent === null) return;
    if (event.target instanceof Node && scroll.contains(event.target)) return;
    const transitions = runningWidthTransitions(scroll);
    if (transitions.length === 0) return;
    if (current && transitions.every((transition) => current?.transitions.includes(transition))) return;
    start(scroll, list, transitions);
  };
  document.addEventListener("transitionrun", onRun);

  return {
    travelling: () => current !== undefined,
    dispose: () => {
      document.removeEventListener("transitionrun", onRun);
      for (const glide of current?.glides ?? []) glide.cancel();
      current = undefined;
    },
  };
}
