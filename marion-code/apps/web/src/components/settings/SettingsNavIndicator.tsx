import { type RefObject, useLayoutEffect, useRef } from "react";

export function SettingsNavIndicator({
  containerRef,
  activePath,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  activePath: string;
}) {
  const indicatorRef = useRef<HTMLSpanElement | null>(null);
  const placedRef = useRef(false);

  useLayoutEffect(() => {
    const container = containerRef.current;
    const indicator = indicatorRef.current;
    if (!container || !indicator) return;

    const place = (animate: boolean) => {
      const active = container.querySelector<HTMLElement>(
        '[data-settings-section][aria-current="page"]',
      );
      if (!active) {
        indicator.dataset.visible = "false";
        placedRef.current = false;
        return;
      }
      const box = container.getBoundingClientRect();
      const target = active.getBoundingClientRect();
      indicator.dataset.animate = animate && placedRef.current ? "true" : "false";
      indicator.style.width = `${target.width}px`;
      indicator.style.height = `${target.height}px`;
      indicator.style.transform = `translate3d(${target.left - box.left}px, ${target.top - box.top}px, 0)`;
      indicator.dataset.visible = "true";
      placedRef.current = true;
    };

    place(true);
    const observer = new ResizeObserver(() => place(false));
    observer.observe(container);
    return () => observer.disconnect();
  }, [activePath, containerRef]);

  return (
    <span
      ref={indicatorRef}
      aria-hidden="true"
      className="settings-nav-indicator"
      data-visible="false"
    />
  );
}
