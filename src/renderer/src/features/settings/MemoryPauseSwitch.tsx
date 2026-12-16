import type { WorkloadSettings } from "@marion/contracts/ipc";
import { Button, Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal, onCleanup, Show } from "solid-js";
import { statsPort } from "../stats/stats-port";
import { useWindowPage } from "../window/window-page-context";

export function MemoryPauseSwitch() {
  const { t } = useText();
  const windowPage = useWindowPage();
  const [settings, setSettings] = createSignal<WorkloadSettings | null>(null);
  const [failed, setFailed] = createSignal(false);
  let live = true;
  onCleanup(() => {
    live = false;
  });
  void statsPort()
    .marionStats.workloadSettings()
    .then((current) => live && setSettings(current))
    .catch(() => live && setFailed(true));

  const state = () => {
    const current = settings();
    if (current) return t(current.pauseOnPressure ? "settings.memoryPause.on" : "settings.memoryPause.off");
    return failed() ? t("settings.memoryPause.loadFailed") : null;
  };

  return (
    <Item data-settings-row="settings.memoryPause.title" class="settings-modal-row">
      <ItemContent>
        <ItemTitle>{t("settings.memoryPause.title")}</ItemTitle>
        <ItemDescription>
          <Show when={state()} fallback={t("settings.memoryPause.description")}>
            {(value) => `${value()} ${t("settings.memoryPause.movedToStats")}`}
          </Show>
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={(event) => windowPage.openStats(event.currentTarget)}
        >
          {t("settings.memoryPause.open")}
        </Button>
      </ItemActions>
    </Item>
  );
}
