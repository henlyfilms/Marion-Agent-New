import { SwitchField } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { actionToast } from "../../action-toast";
import { useFullAccess } from "./full-access";

export function FullAccessSwitch(props: { class?: string }) {
  const { t } = useText();
  const fullAccess = useFullAccess();

  async function change(enabled: boolean): Promise<void> {
    try {
      await fullAccess.set(enabled);
    } catch {
      actionToast.error(t("settings.fullAccess.saveFailed"));
    }
  }

  return (
    <SwitchField
      data-settings-row="settings.fullAccess.title"
      class={props.class ?? ""}
      checked={fullAccess.enabled()}
      disabled={!fullAccess.ready()}
      onChange={(checked) => void change(checked)}
      label={t("settings.fullAccess.title")}
      description={t("settings.fullAccess.description")}
    />
  );
}
