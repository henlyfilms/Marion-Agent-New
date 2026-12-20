import * as SliderPrimitive from "@kobalte/core/slider";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { cx } from "./utils";

export interface SliderFieldProps {
  label: JSX.Element;
  description?: JSX.Element;
  value: number;
  minValue: number;
  maxValue: number;
  step?: number;
  disabled?: boolean;
  formatValue: (value: number) => string;
  onChange?: (value: number) => void;
  onChangeEnd?: (value: number) => void;
  class?: string;
}

const SLIDER_STEP_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

function sliderEvents(props: SliderFieldProps | SeekSliderProps) {
  let pending: number | undefined;
  const finish = () => {
    if (pending === undefined) return;
    const value = pending;
    pending = undefined;
    if (!props.disabled) props.onChangeEnd?.(value);
  };
  return {
    change(values: number[]) {
      const value = values[0];
      if (value === undefined || props.disabled) return;
      pending = value;
      props.onChange?.(value);
    },
    finish,
    keyUp(event: KeyboardEvent) {
      if (SLIDER_STEP_KEYS.has(event.key)) finish();
    },
  };
}

export function SliderField(props: SliderFieldProps): JSX.Element {
  const percent = () => ((props.value - props.minValue) / (props.maxValue - props.minValue)) * 100;
  const events = sliderEvents(props);
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      class={cx("ui-slider-field", props.class)}
      value={[props.value]}
      minValue={props.minValue}
      maxValue={props.maxValue}
      step={props.step ?? 1}
      disabled={props.disabled ?? false}
      getValueLabel={(params) => props.formatValue(params.values[0] ?? props.value)}
      onChange={events.change}
      onChangeEnd={events.finish}
    >
      <div class="ui-slider-header">
        <SliderPrimitive.Label class="ui-slider-label">{props.label}</SliderPrimitive.Label>
        <SliderPrimitive.ValueLabel class="ui-slider-value" />
      </div>
      <Show when={props.description}>
        <SliderPrimitive.Description class="ui-slider-description">{props.description}</SliderPrimitive.Description>
      </Show>
      <SliderPrimitive.Track
        class="ui-slider-track"
        data-cuelume-select={props.disabled ? undefined : ""}
        data-cuelume-emphasis="subtle"
      >
        <SliderPrimitive.Fill class="ui-slider-fill" />
        <SliderPrimitive.Thumb
          class="ui-slider-thumb"
          style={{ left: `${percent()}%` }}
          aria-valuetext={props.formatValue(props.value)}
          aria-disabled={props.disabled ? "true" : undefined}
          onKeyUp={events.keyUp}
        />
      </SliderPrimitive.Track>
    </SliderPrimitive.Root>
  );
}

export interface SeekSliderProps {
  label: string;
  value: number;
  maxValue: number;
  step?: number;
  disabled?: boolean;
  formatValue: (value: number) => string;
  onChange?: (value: number) => void;
  onChangeEnd: (value: number) => void;
  class?: string;
  children?: JSX.Element;
}

export function SeekSlider(props: SeekSliderProps): JSX.Element {
  const percent = () => (props.maxValue > 0 ? (props.value / props.maxValue) * 100 : 0);
  const events = sliderEvents(props);
  return (
    <SliderPrimitive.Root
      data-slot="seek-slider"
      class={cx("ui-seek-slider", props.class)}
      value={[props.value]}
      minValue={0}
      maxValue={Math.max(props.maxValue, 0)}
      step={props.step ?? 1}
      disabled={props.disabled ?? false}
      getValueLabel={(params) => props.formatValue(params.values[0] ?? props.value)}
      onChange={events.change}
      onChangeEnd={events.finish}
    >
      <SliderPrimitive.Track class="ui-seek-slider-track">
        <span class="ui-seek-slider-picture">{props.children}</span>
        <SliderPrimitive.Thumb
          class="ui-seek-slider-thumb"
          style={{ left: `${percent()}%` }}
          aria-label={props.label}
          aria-valuetext={props.formatValue(props.value)}
          aria-disabled={props.disabled ? "true" : undefined}
          onKeyUp={events.keyUp}
        />
      </SliderPrimitive.Track>
    </SliderPrimitive.Root>
  );
}
