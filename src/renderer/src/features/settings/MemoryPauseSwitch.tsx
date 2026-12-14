import type { WorkloadSettings } from "@marion/contracts/ipc";
import { SwitchField } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal, onCleanup } from "solid-js";
import { actionToast } from "../../action-toast";
import { statsPort } from "../stats/stats-port";

export function MemoryPauseSwitch() {
  const { t } = useText();
  const port = () => statsPort().marionStats;
  const [settings, setSettings] = createSignal<WorkloadSettings | null>(null);
  const [saving, setSaving] = createSignal(false);
  let live = true;
  onCleanup(() => {
    live = false;
  });
  void port()
    .workloadSettings()
    .then((current) => live && setSettings(current))
    .catch(() => undefined);

  async function change(enabled: boolean): Promise<void> {
    const current = settings();
    if (!current || saving()) return;
    setSaving(true);
    setSettings({ ...current, pauseOnPressure: enabled });
    try {
      const saved = await port().setWorkloadSettings({ ...current, pauseOnPressure: enabled });
      if (live) setSettings(saved);
    } catch {
      if (live) setSettings(current);
      actionToast.error(t("settings.memoryPause.saveFailed"));
    } finally {
      if (live) setSaving(false);
    }
  }

  return (
    <SwitchField
      data-settings-row="settings.memoryPause.title"
      checked={settings()?.pauseOnPressure ?? true}
      disabled={settings() === null || saving()}
      onChange={(checked) => void change(checked)}
      label={t("settings.memoryPause.title")}
      description={t("settings.memoryPause.description")}
    />
  );
}
