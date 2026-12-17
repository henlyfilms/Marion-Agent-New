import type { BackgroundServiceState } from "@marion/contracts/ipc";
import { Button, Item, ItemActions, ItemContent, ItemDescription, SwitchField } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal, onCleanup, Show } from "solid-js";
import { settingsPort } from "./settings-port";

export function BackgroundServiceRows(props: {
  state: BackgroundServiceState;
  onChange: (state: BackgroundServiceState) => void;
}) {
  const { t } = useText();
  const [checked, setChecked] = createSignal<{ shown: BackgroundServiceState; now: BackgroundServiceState } | null>(
    null,
  );
  const state = () => {
    const latest = checked();
    return latest && latest.shown === props.state ? latest.now : props.state;
  };
  const problem = () =>
    state() === "needs-approval"
      ? t("settings.backgroundService.needsApproval")
      : state() === "unavailable"
        ? t("settings.backgroundService.unavailable")
        : null;

  const refresh = () => {
    const shown = props.state;
    if (state() !== "needs-approval" && state() !== "unavailable") return;
    void settingsPort()
      .getAppBehaviorPreference()
      .then((preference) => {
        if (preference.backgroundService) setChecked({ shown, now: preference.backgroundService });
      })
      .catch(() => undefined);
  };
  window.addEventListener("focus", refresh);
  onCleanup(() => window.removeEventListener("focus", refresh));

  return (
    <>
      <SwitchField
        data-settings-row="settings.backgroundService.title"
        checked={state() !== "off"}
        onChange={(checked) => props.onChange(checked ? "on" : "off")}
        label={t("settings.backgroundService.title")}
        description={`${t("settings.backgroundService.description")} ${t("settings.backgroundService.sleep")}`}
      />
      <Show when={problem()}>
        {(text) => (
          <Item data-settings-row="settings.backgroundService.status" class="settings-modal-row">
            <ItemContent>
              <ItemDescription role="status">{text()}</ItemDescription>
            </ItemContent>
            <Show when={state() === "needs-approval"}>
              <ItemActions>
                <Button variant="outline" size="sm" onClick={() => void settingsPort().openLoginItemsSettings()}>
                  {t("settings.backgroundService.openLoginItems")}
                </Button>
              </ItemActions>
            </Show>
          </Item>
        )}
      </Show>
    </>
  );
}
