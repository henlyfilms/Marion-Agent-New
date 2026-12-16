import { useLayoutEffect, useRef } from "react";

const RESTING_STYLE = {
  position: "absolute",
  top: 0,
  left: 0,
  listStyle: "none",
  pointerEvents: "none",
} as const;

export function SlidingHighlight({
  as: Tag = "span",
  activeKey,
  selector,
  suspended = false,
}: {
  as?: "span" | "li";
  activeKey: string | null;
  selector: string;
  suspended?: boolean;
}) {
  const highlightRef = useRef<HTMLElement | null>(null);
  const placedRef = useRef(false);

  // oxlint-disable-next-line marion-code/no-unreasoned-state-sync -- measures the active row and moves the highlight to it; observers stop on change or unmount
  useLayoutEffect(() => {
    const highlight = highlightRef.current;
    const container = highlight?.parentElement;
    if (!highlight || !container) return;

    const place = (slide: boolean) => {
      const active = suspended ? null : container.querySelector<HTMLElement>(selector);
      if (active === null) {
        delete container.dataset.slidingHighlight;
        highlight.dataset.visible = "false";
        placedRef.current = false;
        return;
      }
      const box = container.getBoundingClientRect();
      const target = active.getBoundingClientRect();
      highlight.dataset.slide = String(slide && placedRef.current);
      highlight.style.width = `${target.width}px`;
      highlight.style.height = `${target.height}px`;
      highlight.style.transform = `translate3d(${target.left - box.left}px, ${target.top - box.top}px, 0)`;
      highlight.dataset.visible = "true";
      container.dataset.slidingHighlight = "";
      placedRef.current = true;
    };

    let at = container.getBoundingClientRect();
    place(true);
    const resizes = new ResizeObserver(() => {
      const next = container.getBoundingClientRect();
      if (next.width === at.width && next.height === at.height) return;
      at = next;
      place(false);
    });
    resizes.observe(container);
    const rows = new MutationObserver((records) => {
      if (records.some((record) => record.target === container)) place(false);
    });
    rows.observe(container, { childList: true });
    return () => {
      resizes.disconnect();
      rows.disconnect();
    };
  }, [activeKey, selector, suspended]);

  return (
    <Tag
      ref={(element: HTMLElement | null) => {
        highlightRef.current = element;
      }}
      aria-hidden="true"
      role="presentation"
      className="sliding-highlight"
      style={RESTING_STYLE}
      data-visible="false"
    />
  );
}
