import type { JSX } from "@solidjs/web";
import { ConfirmDialog } from "./confirm-dialog";

export interface PermissionPromptDialogProps {
  open: boolean;
  title: JSX.Element;
  what: JSX.Element;
  why: JSX.Element;
  icon: JSX.Element;
  allowLabel: string;
  skipLabel: string;
  onAllow: () => void;
  onSkip: () => void;
}

export function PermissionPromptDialog(props: PermissionPromptDialogProps): JSX.Element {
  return (
    <ConfirmDialog
      open={props.open}
      class="ui-permission-prompt"
      tone="default"
      icon={props.icon}
      title={props.title}
      description={props.what}
      confirmLabel={props.allowLabel}
      cancelLabel={props.skipLabel}
      initialFocus="confirm"
      onConfirm={() => props.onAllow()}
      onCancel={() => props.onSkip()}
    >
      <p class="ui-permission-prompt-why">{props.why}</p>
    </ConfirmDialog>
  );
}
