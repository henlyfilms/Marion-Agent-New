import { MAC_ACCESS_ITEMS, type MacAccessItem, type MacAccessResult } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Button, Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal, Show } from "solid-js";
import { type AppPort, appPort } from "../../app-port";
import { explainMacAccess, type PermissionGate, permissionGate } from "../permissions/permission-gate";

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

type Outcome =
  | { kind: "blocked"; items: MacAccessItem[]; restart: boolean }
  | { kind: "skipped"; items: MacAccessItem[] }
  | { kind: "allowed" }
  | { kind: "failed" };

function settleMacAccess(results: readonly MacAccessResult[], skipped: readonly MacAccessItem[]): Outcome {
  const blocked = results.filter((result) => result.status !== "granted").map((result) => result.item);
  if (blocked.length > 0)
    return {
      kind: "blocked",
      items: blocked,
      restart: results.some((result) => result.status === "restart-needed"),
    };
  return skipped.length > 0 ? { kind: "skipped", items: [...skipped] } : { kind: "allowed" };
}

async function reviewMacAccess(
  gate: Pick<PermissionGate, "request">,
  port: AppPort["macAutomation"],
): Promise<Outcome> {
  const results: MacAccessResult[] = [];
  const skipped: MacAccessItem[] = [];
  for (const item of MAC_ACCESS_ITEMS) {
    if (!(await explainMacAccess(gate, port, item, { kind: "settings" }))) {
      skipped.push(item);
      continue;
    }
    results.push(await port.requestItem(item));
  }
  return settleMacAccess(results, skipped);
}

export function MacAccessRow(props: { gate?: PermissionGate }) {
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

  async function review(): Promise<void> {
    if (asking()) return;
    setAsking(true);
    try {
      setOutcome(await reviewMacAccess(props.gate ?? permissionGate, appPort().macAutomation));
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
      return t(current.restart ? "settings.macAccess.blockedRestart" : "settings.macAccess.blocked", {
        items: format.list(current.items.map(itemName)),
      });
    if (current?.kind === "skipped")
      return t("settings.macAccess.skipped", { items: format.list(current.items.map(itemName)) });
    return t("settings.macAccess.description");
  };

  const firstBlocked = (): MacAccessItem | undefined => {
    const current = outcome();
    return current?.kind === "blocked" ? current.items[0] : undefined;
  };

  return (
    <>
      <MacAccessReviewRow
        description={description()}
        firstBlocked={firstBlocked()}
        asking={asking()}
        onReview={review}
      />
    </>
  );
}

function MacAccessReviewRow(props: {
  description: string;
  firstBlocked: MacAccessItem | undefined;
  asking: boolean;
  onReview: () => Promise<void>;
}) {
  const { t } = useText();
  return (
    <Item data-settings-row="settings.macAccess.title" class="settings-modal-row">
      <ItemContent>
        <ItemTitle>{t("settings.macAccess.title")}</ItemTitle>
        <ItemDescription>{props.description}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <Show when={props.firstBlocked}>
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
        <Button type="button" size="sm" variant="outline" disabled={props.asking} onClick={() => void props.onReview()}>
          {props.asking ? t("settings.macAccess.asking") : t("settings.macAccess.review")}
        </Button>
      </ItemActions>
    </Item>
  );
}
