import type { MacAccessItem, MacAccessResult } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Button, Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal, Show } from "solid-js";
import { appPort } from "../../app-port";

const AUTOMATION_APP: Partial<Record<MacAccessItem, AppTextKey>> = {
  calendar: "marketplace.app.automation.app.calendar",
  contacts: "marketplace.app.automation.app.contacts",
  mail: "marketplace.app.automation.app.mail",
  notes: "marketplace.app.automation.app.notes",
  reminders: "marketplace.app.automation.app.reminders",
  messages: "marketplace.app.automation.app.messages",
  safari: "marketplace.app.automation.app.safari",
};

function settingsPane(item: MacAccessItem) {
  if (item === "microphone") return "mac-microphone";
  if (item === "accessibility") return "mac-accessibility";
  if (item === "screen-recording") return "mac-screen-recording";
  return "mac-automation";
}

type Outcome = { kind: "blocked"; items: MacAccessItem[] } | { kind: "allowed" } | { kind: "failed" };

export function MacAccessRow() {
  const { t, format } = useText();
  const [asking, setAsking] = createSignal(false);
  const [outcome, setOutcome] = createSignal<Outcome | null>(null);

  function itemName(item: MacAccessItem): string {
    if (item === "microphone") return t("settings.macAccess.item.microphone");
    if (item === "accessibility") return t("settings.macAccess.item.accessibility");
    if (item === "screen-recording") return t("settings.macAccess.item.screenRecording");
    const app = AUTOMATION_APP[item];
    return t("settings.macAccess.item.automation", { app: app ? t(app) : item });
  }

  function settle(results: readonly MacAccessResult[]): Outcome {
    const blocked = results.filter((result) => result.status !== "granted").map((result) => result.item);
    return blocked.length === 0 ? { kind: "allowed" } : { kind: "blocked", items: blocked };
  }

  async function allowAll(): Promise<void> {
    setAsking(true);
    try {
      setOutcome(settle(await appPort().macAutomation.requestAll()));
    } catch {
      setOutcome({ kind: "failed" });
    } finally {
      setAsking(false);
    }
  }

  const description = (): string => {
    const current = outcome();
    if (current?.kind === "allowed") return t("settings.macAccess.allAllowed");
    if (current?.kind === "failed") return t("settings.macAccess.failed");
    if (current?.kind === "blocked")
      return t("settings.macAccess.blocked", { items: format.list(current.items.map(itemName)) });
    return t("settings.macAccess.description");
  };

  const firstBlocked = (): MacAccessItem | undefined => {
    const current = outcome();
    return current?.kind === "blocked" ? current.items[0] : undefined;
  };

  return (
    <Item data-settings-row="settings.macAccess.title" class="settings-modal-row">
      <ItemContent>
        <ItemTitle>{t("settings.macAccess.title")}</ItemTitle>
        <ItemDescription>{description()}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Show when={firstBlocked()}>
          {(item) => (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => void appPort().openExternal(settingsPane(item()))}
            >
              {t("settings.macAccess.openSettings")}
            </Button>
          )}
        </Show>
        <Button type="button" size="sm" variant="outline" disabled={asking()} onClick={() => void allowAll()}>
          {asking() ? t("settings.macAccess.asking") : t("settings.macAccess.allowAll")}
        </Button>
      </ItemActions>
    </Item>
  );
}
