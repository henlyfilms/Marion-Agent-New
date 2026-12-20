import { Button, type ButtonProps, Gift, LabelTooltip, LabelTooltipTrigger } from "@marion/ui";
import { useText } from "../../text";

export interface ChangelogButtonProps {
  triggerClass?: string;
  size?: ButtonProps["size"];
  tooltipPlacement?: "right" | "bottom" | undefined;
  onOpenChangelog: () => void;
}

export function ChangelogButton(props: ChangelogButtonProps) {
  const { t } = useText();
  return (
    <LabelTooltip content={t("app.help.label")} placement={props.tooltipPlacement}>
      <LabelTooltipTrigger
        as={Button}
        type="button"
        variant="ghost"
        size={props.size}
        class={props.triggerClass}
        aria-label={t("app.help.label")}
        onClick={() => props.onOpenChangelog()}
      >
        <Gift class="changelog-button-icon" aria-hidden="true" />
      </LabelTooltipTrigger>
    </LabelTooltip>
  );
}
