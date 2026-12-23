import type { BuilderLocation } from "@marion/contracts/ipc";
import { Show } from "solid-js";
import { Cloud, Monitor } from "../../icons";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../select";
import { useText } from "../../text";
import { LabelTooltip, LabelTooltipTrigger } from "../../tooltip";
import { cx } from "../../utils";

interface BuilderLocationOption {
  id: BuilderLocation;
  name: string;
  detail: string;
}

export interface BuilderLocationSelectProps {
  value: BuilderLocation;
  computerName?: string | undefined;
  onChange: (location: BuilderLocation) => void;
  disabled?: boolean | undefined;
  class?: string | undefined;
  triggerClass?: string | undefined;
}

function LocationIcon(props: { location: BuilderLocation }) {
  return (
    <Show when={props.location === "cloud"} fallback={<Monitor class="builder-location-icon" aria-hidden="true" />}>
      <Cloud class="builder-location-icon" aria-hidden="true" />
    </Show>
  );
}

export function BuilderLocationSelect(props: BuilderLocationSelectProps) {
  const { t } = useText();
  const options = (): BuilderLocationOption[] => [
    {
      id: "local",
      name: props.computerName ?? t("chat.builderLocation.local"),
      detail: t("chat.builderLocation.localDetail"),
    },
    { id: "cloud", name: t("chat.builderLocation.cloud"), detail: t("chat.builderLocation.cloudDetail") },
  ];
  const selected = () => options().find((option) => option.id === props.value) ?? options()[0];
  return (
    <Select<BuilderLocationOption>
      class={cx("builder-location-select", props.class)}
      options={options()}
      optionValue="id"
      optionTextValue="name"
      value={selected() ?? null}
      disabled={props.disabled ?? false}
      onChange={(option) => {
        if (option && option.id !== props.value) props.onChange(option.id);
      }}
      itemComponent={(item) => (
        <SelectItem item={item.item} class="builder-location-item">
          <span class="builder-location-option">
            <LocationIcon location={item.item.rawValue.id} />
            <span class="builder-location-item-text">
              <span class="builder-location-item-name">{item.item.rawValue.name}</span>
              <span class="builder-location-item-detail">{item.item.rawValue.detail}</span>
            </span>
          </span>
        </SelectItem>
      )}
    >
      <LabelTooltip content={selected()?.detail ?? t("chat.builderLocation.label")}>
        <LabelTooltipTrigger as="span" class="builder-location-tip">
          <SelectTrigger
            size="sm"
            indicator="chevron"
            class={cx("builder-location-trigger", props.triggerClass)}
            data-location={props.value}
            aria-label={t("chat.builderLocation.labelValue", { name: selected()?.name ?? "" })}
          >
            <SelectValue<BuilderLocationOption>>
              {(state) => (
                <span class="builder-location-value">
                  <LocationIcon location={state.selectedOption()?.id ?? props.value} />
                  <span class="builder-location-label">{state.selectedOption()?.name ?? selected()?.name}</span>
                </span>
              )}
            </SelectValue>
          </SelectTrigger>
        </LabelTooltipTrigger>
      </LabelTooltip>
      <SelectContent />
    </Select>
  );
}
