import { Button, IconButton, RefreshCw } from "@marion/ui";
import { createSignal, Show } from "solid-js";
import { prefersReducedMotion } from "../../utils";
import "./usage-refresh-button.css";

export function UsageRefreshButton(props: {
  label: string;
  busy: boolean;
  labelShown?: boolean | undefined;
  onClick: () => void;
}) {
  const [turning, setTurning] = createSignal(false);
  const press = () => {
    setTurning(!prefersReducedMotion());
    props.onClick();
  };
  const finishTurn = () => {
    if (!props.busy) setTurning(false);
  };
  return (
    <Show
      when={props.labelShown}
      fallback={
        <IconButton
          variant="outline"
          class="usage-refresh-button"
          label={props.label}
          aria-busy={props.busy ? "true" : undefined}
          data-turning={turning() ? "" : undefined}
          onClick={press}
          onAnimationIteration={finishTurn}
        >
          <RefreshCw />
        </IconButton>
      }
    >
      <Button
        variant="ghost"
        size="sm"
        type="button"
        class="usage-refresh-button"
        aria-busy={props.busy ? "true" : undefined}
        data-turning={turning() ? "" : undefined}
        onClick={press}
        onAnimationIteration={finishTurn}
      >
        <RefreshCw aria-hidden="true" />
        <span>{props.label}</span>
      </Button>
    </Show>
  );
}
