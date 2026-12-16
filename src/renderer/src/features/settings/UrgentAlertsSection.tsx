import {
  PHONE_ALERT_KINDS,
  type PhoneAlertChannel,
  type PhoneAlertKind,
  type PhoneAlertSettings,
  type SetPhoneAlertSettingsInput,
} from "@marion/contracts/ipc";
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
  SwitchField,
} from "@marion/ui";
import { createStore, For, onSettled, Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { useI18n } from "../../i18n-context";
import { settingsPort } from "./settings-port";

const KIND_TEXT = {
  "action-card": "settings.alerts.kind.actionCard",
  approval: "settings.alerts.kind.approval",
  blocked: "settings.alerts.kind.blocked",
  done: "settings.alerts.kind.done",
} as const satisfies Record<PhoneAlertKind, AppTextKey>;

const TEXT_LIMIT = 200;
const URL_LIMIT = 2048;
const TOKEN_LIMIT = 512;

interface AlertsFormState {
  saved: PhoneAlertSettings | null;
  draft: SetPhoneAlertSettingsInput | null;
  token: string;
  clearToken: boolean;
  busy: boolean;
  pushDevices: number;
  error: string | null;
}

function draftFrom(settings: PhoneAlertSettings): SetPhoneAlertSettingsInput {
  return {
    showDetails: settings.showDetails,
    kinds: { ...settings.kinds },
    push: { ...settings.push },
    ntfy: {
      enabled: settings.ntfy.enabled,
      serverUrl: settings.ntfy.serverUrl,
      topic: settings.ntfy.topic,
      showDetails: settings.ntfy.showDetails,
    },
    imessage: { ...settings.imessage },
  };
}

export function UrgentAlertsSection() {
  const i18n = useI18n();
  const [form, setForm] = createStore<AlertsFormState>({
    saved: null,
    draft: null,
    token: "",
    clearToken: false,
    busy: false,
    pushDevices: 0,
    error: null,
  });

  function failed(failure: unknown, fallback: AppTextKey): void {
    setForm((state) => {
      state.error = failure instanceof Error ? failure.message : i18n.t(fallback);
    });
  }

  function load(settings: PhoneAlertSettings): void {
    setForm((state) => {
      state.saved = settings;
      state.draft = draftFrom(settings);
      state.token = "";
      state.clearToken = false;
    });
  }

  function fetchSettings(): void {
    setForm((state) => {
      state.error = null;
    });
    void settingsPort()
      .phoneAccess.getAlertSettings()
      .then(load)
      .catch((failure: unknown) => failed(failure, "error.connector.phoneAlertSettingsFailed"));
  }

  onSettled(() => {
    const phone = settingsPort().phoneAccess;
    fetchSettings();
    const showDevices = (count: number) =>
      setForm((state) => {
        state.pushDevices = count;
      });
    void phone
      .getStatus()
      .then((status) => showDevices(status.pushDevices))
      .catch((failure: unknown) => failed(failure, "error.connector.phoneAccessFailed"));
    return phone.onChanged((status) => showDevices(status.pushDevices));
  });

  function change(update: (draft: SetPhoneAlertSettingsInput) => void): void {
    setForm((state) => {
      if (state.draft) update(state.draft);
    });
  }

  const dirty = () =>
    form.token.trim() !== "" ||
    form.clearToken ||
    (form.saved !== null &&
      form.draft !== null &&
      JSON.stringify(draftFrom(form.saved)) !== JSON.stringify(form.draft));

  async function save(): Promise<boolean> {
    const draft = form.draft;
    if (!draft) return false;
    setForm((state) => {
      state.busy = true;
      state.error = null;
    });
    try {
      const token = form.clearToken ? null : form.token.trim() ? form.token.trim() : undefined;
      const input: SetPhoneAlertSettingsInput = {
        ...draft,
        kinds: { ...draft.kinds },
        push: { ...draft.push },
        imessage: { ...draft.imessage },
        ntfy: { ...draft.ntfy, ...(token === undefined ? {} : { token }) },
      };
      load(await settingsPort().phoneAccess.setAlertSettings(input));
      actionToast.success(i18n.t("settings.alerts.saved"));
      return true;
    } catch (failure) {
      failed(failure, "error.connector.phoneAlertSettingsFailed");
      return false;
    } finally {
      setForm((state) => {
        state.busy = false;
      });
    }
  }

  async function test(channel: PhoneAlertChannel): Promise<void> {
    if (dirty() && !(await save())) return;
    setForm((state) => {
      state.busy = true;
      state.error = null;
    });
    try {
      const report = await settingsPort().phoneAccess.sendTestAlert({ channel });
      const result = report.deliveries.find((entry) => entry.channel === channel);
      if (result?.outcome === "sent") actionToast.success(i18n.t("settings.alerts.testSent"));
      else actionToast.error(result?.detail ?? i18n.t("settings.alerts.testFailed"));
    } catch (failure) {
      failed(failure, "settings.alerts.testFailed");
    } finally {
      setForm((state) => {
        state.busy = false;
      });
    }
  }

  const testButton = (channel: PhoneAlertChannel) => (
    <Button variant="outline" size="sm" type="button" disabled={form.busy} onClick={() => void test(channel)}>
      {i18n.t("settings.alerts.test")}
    </Button>
  );

  return (
    <Show
      when={form.draft}
      fallback={
        <Show when={form.error}>
          {(message) => (
            <SettingsSection title={i18n.t("settings.alerts.title")}>
              <ItemGroup class="settings-modal-card">
                <Item class="settings-modal-row">
                  <ItemContent>
                    <ItemDescription role="alert">{message()}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button variant="outline" size="sm" type="button" onClick={fetchSettings}>
                      {i18n.t("common.tryAgain")}
                    </Button>
                  </ItemActions>
                </Item>
              </ItemGroup>
            </SettingsSection>
          )}
        </Show>
      }
    >
      {(draft) => (
        <SettingsSection title={i18n.t("settings.alerts.title")}>
          <ItemGroup class="settings-modal-card">
            <Item data-settings-row="settings.alerts.title" class="settings-modal-row">
              <ItemContent>
                <ItemDescription>{i18n.t("settings.alerts.description")}</ItemDescription>
              </ItemContent>
            </Item>
            <SwitchField
              data-settings-row="settings.alerts.showDetails.title"
              checked={draft().showDetails}
              disabled={form.busy}
              onChange={(checked) =>
                change((value) => {
                  value.showDetails = checked;
                })
              }
              label={i18n.t("settings.alerts.showDetails.title")}
              description={i18n.t("settings.alerts.showDetails.description")}
            />
            <Item class="settings-modal-row">
              <ItemContent>
                <ItemTitle>{i18n.t("settings.alerts.kinds.title")}</ItemTitle>
                <For each={PHONE_ALERT_KINDS}>
                  {(kind) => (
                    <SwitchField
                      checked={draft().kinds[kind]}
                      disabled={form.busy}
                      onChange={(checked) =>
                        change((value) => {
                          value.kinds[kind] = checked;
                        })
                      }
                      label={i18n.t(KIND_TEXT[kind])}
                    />
                  )}
                </For>
              </ItemContent>
            </Item>
            <Item class="settings-modal-row">
              <ItemContent>
                <SwitchField
                  data-settings-row="settings.alerts.push.title"
                  checked={draft().push.enabled}
                  disabled={form.busy}
                  onChange={(checked) =>
                    change((value) => {
                      value.push.enabled = checked;
                    })
                  }
                  label={i18n.t("settings.alerts.push.title")}
                  description={i18n.t("settings.alerts.push.description")}
                />
                <ItemDescription role="status">
                  {i18n.t("settings.alerts.push.devices", { count: form.pushDevices })}
                </ItemDescription>
                <ItemActions>{testButton("push")}</ItemActions>
              </ItemContent>
            </Item>
            <Item class="settings-modal-row">
              <ItemContent>
                <SwitchField
                  data-settings-row="settings.alerts.ntfy.title"
                  checked={draft().ntfy.enabled}
                  disabled={form.busy}
                  onChange={(checked) =>
                    change((value) => {
                      value.ntfy.enabled = checked;
                    })
                  }
                  label={i18n.t("settings.alerts.ntfy.title")}
                  description={i18n.t("settings.alerts.ntfy.description")}
                />
                <Input
                  type="url"
                  size="sm"
                  autocomplete="off"
                  spellcheck={false}
                  maxlength={URL_LIMIT}
                  aria-label={i18n.t("settings.alerts.ntfy.server")}
                  placeholder={i18n.t("settings.alerts.ntfy.server")}
                  value={draft().ntfy.serverUrl}
                  disabled={form.busy}
                  onValueChange={(serverUrl) =>
                    change((value) => {
                      value.ntfy.serverUrl = serverUrl;
                    })
                  }
                />
                <Input
                  type="text"
                  size="sm"
                  autocomplete="off"
                  spellcheck={false}
                  maxlength={TEXT_LIMIT}
                  aria-label={i18n.t("settings.alerts.ntfy.topic")}
                  placeholder={i18n.t("settings.alerts.ntfy.topic")}
                  value={draft().ntfy.topic}
                  disabled={form.busy}
                  onValueChange={(topic) =>
                    change((value) => {
                      value.ntfy.topic = topic;
                    })
                  }
                />
                <Input
                  type="password"
                  size="sm"
                  autocomplete="off"
                  spellcheck={false}
                  maxlength={TOKEN_LIMIT}
                  aria-label={i18n.t("settings.alerts.ntfy.token")}
                  placeholder={
                    form.saved?.ntfy.hasToken && !form.clearToken
                      ? i18n.t("settings.alerts.ntfy.tokenSaved")
                      : i18n.t("settings.alerts.ntfy.token")
                  }
                  value={form.token}
                  disabled={form.busy}
                  onValueChange={(token) =>
                    setForm((state) => {
                      state.token = token;
                      state.clearToken = false;
                    })
                  }
                />
                <SwitchField
                  checked={draft().ntfy.showDetails}
                  disabled={form.busy}
                  onChange={(checked) =>
                    change((value) => {
                      value.ntfy.showDetails = checked;
                    })
                  }
                  label={i18n.t("settings.alerts.ntfy.showDetails")}
                />
                <ItemActions>
                  <Show when={form.saved?.ntfy.hasToken && !form.clearToken}>
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      disabled={form.busy}
                      onClick={() =>
                        setForm((state) => {
                          state.clearToken = true;
                          state.token = "";
                        })
                      }
                    >
                      {i18n.t("settings.alerts.ntfy.clearToken")}
                    </Button>
                  </Show>
                  {testButton("ntfy")}
                </ItemActions>
              </ItemContent>
            </Item>
            <Item class="settings-modal-row">
              <ItemContent>
                <SwitchField
                  data-settings-row="settings.alerts.imessage.title"
                  checked={draft().imessage.enabled}
                  disabled={form.busy}
                  onChange={(checked) =>
                    change((value) => {
                      value.imessage.enabled = checked;
                    })
                  }
                  label={i18n.t("settings.alerts.imessage.title")}
                  description={i18n.t("settings.alerts.imessage.description")}
                />
                <Input
                  type="text"
                  size="sm"
                  autocomplete="off"
                  spellcheck={false}
                  maxlength={TEXT_LIMIT}
                  aria-label={i18n.t("settings.alerts.imessage.recipient")}
                  placeholder={i18n.t("settings.alerts.imessage.recipient")}
                  value={draft().imessage.recipient}
                  disabled={form.busy}
                  onValueChange={(recipient) =>
                    change((value) => {
                      value.imessage.recipient = recipient;
                    })
                  }
                />
                <SwitchField
                  checked={draft().imessage.onlyWhenPushFails}
                  disabled={form.busy}
                  onChange={(checked) =>
                    change((value) => {
                      value.imessage.onlyWhenPushFails = checked;
                    })
                  }
                  label={i18n.t("settings.alerts.imessage.onlyWhenPushFails")}
                />
                <ItemActions>{testButton("imessage")}</ItemActions>
              </ItemContent>
            </Item>
            <Show when={form.error}>
              {(message) => (
                <Item class="settings-modal-row">
                  <ItemContent>
                    <ItemDescription role="alert">{message()}</ItemDescription>
                  </ItemContent>
                </Item>
              )}
            </Show>
            <Item class="settings-modal-row">
              <ItemContent />
              <ItemActions>
                <Button type="button" size="sm" disabled={form.busy || !dirty()} onClick={() => void save()}>
                  {i18n.t("settings.alerts.save")}
                </Button>
              </ItemActions>
            </Item>
          </ItemGroup>
        </SettingsSection>
      )}
    </Show>
  );
}
