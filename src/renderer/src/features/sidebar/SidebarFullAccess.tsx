import { Button, LockOpen } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { Show } from "solid-js";
import { useFullAccess } from "../settings/full-access";
import { useSettings } from "../settings/settings-context";

export function SidebarFullAccess() {
  const { t } = useText();
  const fullAccess = useFullAccess();
  const { openAppSettingRow } = useSettings();
  return (
    <Show when={fullAccess.enabled()}>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        class="sidebar-full-access"
        aria-label={t("settings.fullAccess.indicatorLabel")}
        title={t("settings.fullAccess.indicatorLabel")}
        onClick={(event: MouseEvent) =>
          openAppSettingRow(
            "general",
            "settings.fullAccess.title",
            event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
          )
        }
      >
        <LockOpen class="sidebar-full-access-icon" aria-hidden="true" />
        <span>{t("settings.fullAccess.indicator")}</span>
      </Button>
    </Show>
  );
}
