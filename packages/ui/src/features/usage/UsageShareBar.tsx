import { LabelTooltip, LabelTooltipTrigger } from "@marion/ui";
import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { useText } from "../../text";

export interface UsageShareSegment {
  key: string;
  label: string;
  value: number;
  color: string;
}

export const USAGE_TYPE_COLORS = {
  input: "color-mix(in oklab, var(--marion-text-primary) 60%, var(--marion-bg-canvas))",
  cacheRead: "color-mix(in oklab, var(--marion-text-primary) 30%, var(--marion-bg-canvas))",
  cacheWrite: "color-mix(in oklab, var(--marion-text-primary) 72%, var(--marion-bg-canvas))",
  output: "var(--marion-text-primary)",
  other: "color-mix(in oklab, var(--marion-text-primary) 44%, var(--marion-bg-canvas))",
} as const;

export function UsageShareBar(props: {
  label: string;
  segments: readonly UsageShareSegment[];
  format: (value: number) => string;
  aside?: JSX.Element;
}) {
  const { t, format } = useText();
  const visible = () => props.segments.filter((segment) => segment.value > 0);
  const total = () => visible().reduce((sum, segment) => sum + segment.value, 0);
  const share = (value: number) => format.percent(total() > 0 ? value / total() : 0, { maximumFractionDigits: 1 });
  return (
    <Show when={total() > 0}>
      <section class="usage-share" aria-label={props.label}>
        <div class="usage-share-head">
          <h3>{props.label}</h3>
          {props.aside}
        </div>
        <div class="usage-share-bar" aria-hidden="true">
          <For each={visible()}>
            {(segment) => (
              <LabelTooltip
                content={t("usage.share.segment", {
                  label: segment.label,
                  value: props.format(segment.value),
                  share: share(segment.value),
                })}
              >
                <LabelTooltipTrigger
                  as="span"
                  class="usage-share-part"
                  style={{ flex: `${(segment.value / total()) * 100} 1 0`, background: segment.color }}
                />
              </LabelTooltip>
            )}
          </For>
        </div>
        <ul class="usage-share-legend">
          <For each={visible()}>
            {(segment) => (
              <li>
                <span class="usage-share-swatch" style={{ background: segment.color }} aria-hidden="true" />
                <span class="usage-share-label">{segment.label}</span>
                <span class="usage-share-value">{props.format(segment.value)}</span>
                <span class="sr-only">{share(segment.value)}</span>
              </li>
            )}
          </For>
        </ul>
      </section>
    </Show>
  );
}
