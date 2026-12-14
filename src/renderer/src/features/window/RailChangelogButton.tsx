import { ChangelogButton, type ChangelogButtonProps } from "@marion/ui/features/updates/ChangelogButton";

export function RailChangelogButton(props: {
  onOpenChangelog: () => void;
  triggerClass?: string;
  size?: ChangelogButtonProps["size"];
  tooltipPlacement?: ChangelogButtonProps["tooltipPlacement"];
}) {
  return (
    <ChangelogButton
      triggerClass={props.triggerClass ?? "window-rail-button"}
      size={props.size}
      tooltipPlacement={props.tooltipPlacement}
      onOpenChangelog={props.onOpenChangelog}
    />
  );
}
