import type { RoutineWakeStatus } from "@marion/contracts/ipc";
import { Button, CopyButton, Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal, Show } from "solid-js";
import { settingsPort } from "./settings-port";

export function RoutineWakeRow(props: { status: RoutineWakeStatus }) {
  const { t, format } = useText();
  const [checked, setChecked] = createSignal<RoutineWakeStatus | null>(null);
  const [checking, setChecking] = createSignal(false);
  const [failed, setFailed] = createSignal(false);
  const status = () => checked() ?? props.status;

  async function check(): Promise<void> {
    if (checking()) return;
    setChecking(true);
    setFailed(false);
    try {
      setChecked((await settingsPort().getAppBehaviorPreference()).routineWakeStatus);
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  }

  const command = (): string | null => {
    const current = status();
    return current.state === "needs-command" ? current.command : null;
  };
  const description = (): string => {
    const current = status();
    if (failed()) return t("settings.wakeForRoutines.checkFailed");
    if (current.state === "no-routine") return t("settings.wakeForRoutines.noRoutine");
    const time = format.date(new Date(current.runAt), { weekday: "short", hour: "numeric", minute: "2-digit" });
    if (current.state === "on-battery") return t("settings.wakeForRoutines.onBattery", { time });
    if (current.state === "ready") return t("settings.wakeForRoutines.ready", { time });
    return t("settings.wakeForRoutines.needsCommand", { time });
  };

  return (
    <Item data-settings-row="settings.wakeForRoutines.status">
      <ItemContent>
        <ItemTitle>{t("settings.wakeForRoutines.status")}</ItemTitle>
        <ItemDescription role="status">{description()}</ItemDescription>
        <Show when={command()}>{(text) => <code class="settings-command">{text()}</code>}</Show>
      </ItemContent>
      <ItemActions>
        <Show when={command()}>
          {(text) => (
            <CopyButton
              value={text()}
              label={t("settings.wakeForRoutines.copy")}
              copiedLabel={t("common.copied")}
              iconOnly
            />
          )}
        </Show>
        <Button variant="outline" size="sm" loading={checking()} onClick={() => void check()}>
          {t("settings.wakeForRoutines.check")}
        </Button>
      </ItemActions>
    </Item>
  );
}
