import { useText } from "../../text";

const RING_RADIUS = 6.25;

export interface StepsRingPillProps {
  done: number;
  total: number;
  class?: string;
}

export function StepsRingPill(props: StepsRingPillProps) {
  const { t } = useText();
  const total = () => Math.max(0, Math.floor(props.total));
  const done = () => Math.min(Math.max(0, Math.floor(props.done)), total());
  const remaining = () => (total() > 0 ? 1 - done() / total() : 1);
  return (
    <span
      class={["steps-ring-pill", props.class]}
      role="img"
      aria-label={t("chat.liveWork.stepsLabel", { done: done(), count: total() })}
    >
      <svg viewBox="0 0 16 16" fill="none" class="steps-ring" aria-hidden="true">
        <circle class="steps-ring-track" cx="8" cy="8" r={RING_RADIUS} />
        <circle
          class="steps-ring-value"
          cx="8"
          cy="8"
          r={RING_RADIUS}
          pathLength="1"
          stroke-dasharray="1"
          stroke-dashoffset={String(remaining())}
          transform="rotate(-90 8 8)"
        />
      </svg>
      <span class="steps-ring-pill-count" aria-hidden="true">
        {t("chat.liveWork.steps", { done: done(), count: total() })}
      </span>
    </span>
  );
}
