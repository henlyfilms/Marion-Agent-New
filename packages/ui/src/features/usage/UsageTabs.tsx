import type { AppTextKey } from "@marion/i18n";
import { SlidingTabs } from "@marion/ui";
import { For } from "solid-js";
import { useText } from "../../text";

export function UsageTabs<Value extends string>(props: {
  label: string;
  options: readonly Value[];
  optionLabels: Record<Value, AppTextKey>;
  value: Value;
  onChange: (value: Value) => void;
  class?: string;
}) {
  const { t } = useText();
  const optionLabel = (value: Value): AppTextKey => props.optionLabels[value];
  return (
    <SlidingTabs.Root
      class={props.class}
      value={props.value}
      onChange={(value) => {
        const next = props.options.find((option) => option === value);
        if (next && next !== props.value) props.onChange(next);
      }}
    >
      <SlidingTabs.List aria-label={props.label}>
        <For each={props.options}>
          {(option) => <SlidingTabs.Trigger value={option}>{t(optionLabel(option))}</SlidingTabs.Trigger>}
        </For>
      </SlidingTabs.List>
    </SlidingTabs.Root>
  );
}
