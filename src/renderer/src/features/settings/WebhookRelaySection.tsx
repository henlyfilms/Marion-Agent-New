import type { WebhookRelayConnection, WebhookRelayStatus } from "@marion/contracts/ipc";
import { WEBHOOK_RELAY_TOKEN_MAX_LENGTH, WEBHOOK_RELAY_URL_MAX_LENGTH } from "@marion/contracts/webhook-relay-protocol";
import type { AppTextKey } from "@marion/i18n";
import {
  Button,
  Input,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  SettingsSection,
} from "@marion/ui";
import { createStore, Show } from "solid-js";
import { appPort } from "../../app-port";
import { useI18n } from "../../i18n-context";
import { SettingsLoadError } from "./SettingsLoadError";
import { settingsPort } from "./settings-port";
import { loadWhileSettingsTabActive } from "./settings-tab-load";

const CONNECTION_TEXT = {
  "not-set-up": "settings.connections.webhookRelay.status.notSetUp",
  connecting: "settings.connections.webhookRelay.status.connecting",
  connected: "settings.connections.webhookRelay.status.connected",
  offline: "settings.connections.webhookRelay.status.offline",
  unauthorized: "settings.connections.webhookRelay.status.unauthorized",
} as const satisfies Record<WebhookRelayConnection, AppTextKey>;

interface WebhookRelayFormState {
  status: WebhookRelayStatus | null;
  url: string;
  token: string;
  busy: boolean;
}

export function WebhookRelaySection(props: { onError: (message: string | null) => void }) {
  const i18n = useI18n();
  const [form, setForm] = createStore<WebhookRelayFormState>({ status: null, url: "", token: "", busy: false });

  function show(status: WebhookRelayStatus): void {
    setForm((state) => {
      state.status = status;
      if (status.url !== null && state.url.length === 0) state.url = status.url;
    });
  }

  const relay = loadWhileSettingsTabActive({
    read: () => settingsPort().webhookRelay.getStatus(),
    show,
    follow: (changed) =>
      settingsPort().webhookRelay.onChanged((status) => {
        setForm((state) => {
          state.status = status;
        });
        changed();
      }),
    failed: () => i18n.t("settings.connections.webhookRelay.loadFailed"),
  });

  async function run(action: () => Promise<WebhookRelayStatus>, after?: () => void): Promise<void> {
    setForm((state) => {
      state.busy = true;
    });
    try {
      const status = await action();
      setForm((state) => {
        state.status = status;
      });
      after?.();
      props.onError(null);
    } catch (failure) {
      props.onError(failure instanceof Error ? failure.message : i18n.t("error.connector.webhookRelaySaveFailed"));
    } finally {
      setForm((state) => {
        state.busy = false;
      });
    }
  }

  const save = () =>
    run(
      () => settingsPort().webhookRelay.save({ url: form.url, token: form.token.trim() || null }),
      () =>
        setForm((state) => {
          state.token = "";
        }),
    );

  const remove = () =>
    run(
      () => settingsPort().webhookRelay.remove(),
      () =>
        setForm((state) => {
          state.url = "";
          state.token = "";
        }),
    );

  const test = () => run(() => settingsPort().webhookRelay.test());

  const configured = () => form.status?.configured === true;

  return (
    <SettingsSection title={i18n.t("settings.connections.webhookRelay.title")}>
      <Show when={relay.error()}>{(message) => <SettingsLoadError message={message()} onRetry={relay.retry} />}</Show>
      <ItemGroup class="settings-modal-card">
        <Item data-settings-row="settings.connections.webhookRelay.title" class="settings-modal-row">
          <ItemContent>
            <ItemTitle>{i18n.t("settings.connections.webhookRelay.title")}</ItemTitle>
            <ItemDescription>{i18n.t("settings.connections.webhookRelay.description")}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button size="sm" variant="outline" onClick={() => void appPort().openExternal("webhook-relay-guide")}>
              {i18n.t("settings.connections.webhookRelay.help")}
            </Button>
          </ItemActions>
        </Item>
        <Item class="settings-modal-row">
          <ItemContent>
            <Input
              type="url"
              size="sm"
              autocomplete="off"
              spellcheck={false}
              maxlength={WEBHOOK_RELAY_URL_MAX_LENGTH}
              aria-label={i18n.t("settings.connections.webhookRelay.url")}
              placeholder={i18n.t("settings.connections.webhookRelay.urlPlaceholder")}
              value={form.url}
              disabled={form.busy}
              onValueChange={(url) =>
                setForm((state) => {
                  state.url = url;
                })
              }
            />
            <Input
              type="password"
              size="sm"
              autocomplete="off"
              spellcheck={false}
              maxlength={WEBHOOK_RELAY_TOKEN_MAX_LENGTH}
              aria-label={i18n.t("settings.connections.webhookRelay.token")}
              placeholder={
                configured()
                  ? i18n.t("settings.connections.webhookRelay.tokenSaved")
                  : i18n.t("settings.connections.webhookRelay.tokenPlaceholder")
              }
              value={form.token}
              disabled={form.busy}
              onValueChange={(token) =>
                setForm((state) => {
                  state.token = token;
                })
              }
            />
          </ItemContent>
          <ItemActions>
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={form.busy || !form.url.trim() || (!configured() && !form.token.trim())}
              onClick={() => void save()}
            >
              {i18n.t("settings.connections.webhookRelay.save")}
            </Button>
          </ItemActions>
        </Item>
        <Item class="settings-modal-row">
          <ItemContent>
            <ItemDescription role="status">
              {i18n.t(CONNECTION_TEXT[form.status?.connection ?? "not-set-up"])}
            </ItemDescription>
          </ItemContent>
          <Show when={configured()}>
            <ItemActions>
              <Button variant="outline" size="sm" type="button" disabled={form.busy} onClick={() => void test()}>
                {i18n.t("settings.connections.webhookRelay.test")}
              </Button>
              <Button variant="outline" size="sm" type="button" disabled={form.busy} onClick={() => void remove()}>
                {i18n.t("settings.connections.webhookRelay.remove")}
              </Button>
            </ItemActions>
          </Show>
        </Item>
      </ItemGroup>
    </SettingsSection>
  );
}
