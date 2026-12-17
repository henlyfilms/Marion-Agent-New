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
import { useText } from "@marion/ui/text";
import { createMemo, createSignal, For, Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { useI18n } from "../../i18n-context";
import { settingsPort } from "./settings-port";
import { whileSettingsTabActive } from "./settings-tab-activity";

const KIND_TEXT = {
  "action-card": "settings.alerts.kind.actionCard",
  approval: "settings.alerts.kind.approval",
  blocked: "settings.alerts.kind.blocked",
  done: "settings.alerts.kind.done",
} as const satisfies Record<PhoneAlertKind, AppTextKey>;

const TEXT_LIMIT = 200;
const URL_LIMIT = 2048;
const TOKEN_LIMIT = 512;

type AlertText = "server" | "topic" | "recipient";
type AlertField = AlertText | "token" | "settings";

interface AlertEdit {
  field: AlertField;
  apply: (input: SetPhoneAlertSettingsInput) => SetPhoneAlertSettingsInput;
}

const ALERT_TEXTS: readonly AlertText[] = ["server", "topic", "recipient"];

const keptTexts: Partial<Record<AlertText, string>> = {};

function inputFrom(settings: PhoneAlertSettings): SetPhoneAlertSettingsInput {
  const { enabled, serverUrl, topic, showDetails } = settings.ntfy;
  return {
    showDetails: settings.showDetails,
    kinds: { ...settings.kinds },
    push: { ...settings.push },
    ntfy: { enabled, serverUrl, topic, showDetails },
    imessage: { ...settings.imessage },
  };
}

function alertText(settings: SetPhoneAlertSettingsInput, field: AlertText): string {
  if (field === "server") return settings.ntfy.serverUrl;
  return field === "topic" ? settings.ntfy.topic : settings.imessage.recipient;
}

function withAlertText(
  settings: SetPhoneAlertSettingsInput,
  field: AlertText,
  text: string,
): SetPhoneAlertSettingsInput {
  if (field === "server") return { ...settings, ntfy: { ...settings.ntfy, serverUrl: text } };
  if (field === "topic") return { ...settings, ntfy: { ...settings.ntfy, topic: text } };
  return { ...settings, imessage: { ...settings.imessage, recipient: text } };
}

export function UrgentAlertsSection() {
  const i18n = useI18n();
  const { errorMessage } = useText();
  const [saved, setSaved] = createSignal<PhoneAlertSettings | null>(null);
  const [edits, setEdits] = createSignal<readonly AlertEdit[]>([]);
  const [texts, setTexts] = createSignal<Partial<Record<AlertText, string>>>({ ...keptTexts });
  const [token, setToken] = createSignal("");
  const [errors, setErrors] = createSignal<Partial<Record<AlertField, string>>>({});
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [pushDevices, setPushDevices] = createSignal(0);
  const [testing, setTesting] = createSignal(false);
  const inputs: Partial<Record<AlertText, HTMLInputElement>> = {};
  const typed: Partial<Record<AlertText, string>> = { ...keptTexts };
  const refused = new Set<AlertField>();
  let current: PhoneAlertSettings | null = null;
  let waiting: readonly AlertEdit[] = [];
  let typedToken = "";
  let sentToken = "";
  let queue: Promise<unknown> = Promise.resolve();
  let shown = true;

  const draft = createMemo(() => {
    const settings = saved();
    return settings ? edits().reduce((input, edit) => edit.apply(input), inputFrom(settings)) : null;
  });

  const wanted = (settings: PhoneAlertSettings) =>
    waiting.reduce((input, edit) => edit.apply(input), inputFrom(settings));
  const failureText = (failure: unknown, fallback: AppTextKey) => errorMessage(failure, i18n.t(fallback));

  function setError(field: AlertField, message: string | undefined): void {
    if (message === undefined) refused.delete(field);
    else refused.add(field);
    setErrors((previous) => ({ ...previous, [field]: message }));
  }

  function keepText(field: AlertText, text: string | undefined): void {
    if (text === undefined) {
      delete typed[field];
      delete keptTexts[field];
    } else {
      typed[field] = text;
      keptTexts[field] = text;
    }
    setTexts({ ...typed });
  }

  function save(edit: AlertEdit): Promise<boolean> {
    waiting = [...waiting, edit];
    setEdits(waiting);
    const result = queue.then(async () => {
      if (!current) return false;
      try {
        current = await settingsPort().phoneAccess.setAlertSettings(edit.apply(inputFrom(current)));
        setSaved(current);
        setError(edit.field, undefined);
        return true;
      } catch (failure) {
        const message = failureText(failure, "error.connector.phoneAlertSettingsFailed");
        setError(edit.field, message);
        if (!shown) actionToast.error(message);
        return false;
      } finally {
        waiting = waiting.filter((other) => other !== edit);
        setEdits(waiting);
      }
    });
    queue = result;
    return result;
  }

  function change(apply: AlertEdit["apply"], field: AlertField = "settings"): void {
    void save({ field, apply });
  }

  async function commitText(field: AlertText): Promise<void> {
    const text = typed[field]?.trim();
    if (text === undefined || !current) return;
    if (text === alertText(wanted(current), field)) {
      if (text !== alertText(inputFrom(current), field)) return;
      keepText(field, undefined);
      setError(field, undefined);
      return;
    }
    if (!(await save({ field, apply: (input) => withAlertText(input, field, text) }))) return;
    if (typed[field]?.trim() === text) keepText(field, undefined);
    actionToast.success(i18n.t("settings.alerts.saved"));
  }

  async function saveToken(next: string | null): Promise<void> {
    sentToken = next ?? "";
    const done = await save({ field: "token", apply: (input) => ({ ...input, ntfy: { ...input.ntfy, token: next } }) });
    sentToken = "";
    if (!done) return;
    if (typedToken.trim() === (next ?? "")) typeToken("");
    actionToast.success(i18n.t("settings.alerts.saved"));
  }

  function commitToken(): void {
    const text = typedToken.trim();
    if (text !== "" && text !== sentToken) void saveToken(text);
  }

  function typeToken(text: string): void {
    typedToken = text;
    setToken(text);
  }

  function needsText(field: AlertText, message: AppTextKey): boolean {
    if (current && alertText(wanted(current), field) !== "") return false;
    setError(field, i18n.t(message));
    requestAnimationFrame(() => inputs[field]?.focus());
    return true;
  }

  function switchNtfy(enabled: boolean): void {
    if (enabled && needsText("topic", "error.connector.phoneAlertNtfyTopic")) return;
    if (enabled && needsText("server", "error.connector.phoneAlertNtfyUrl")) return;
    change((input) => ({ ...input, ntfy: { ...input.ntfy, enabled } }), enabled ? "topic" : "settings");
  }

  function switchIMessage(enabled: boolean): void {
    if (enabled && needsText("recipient", "error.connector.phoneAlertRecipient")) return;
    change((input) => ({ ...input, imessage: { ...input.imessage, enabled } }), enabled ? "recipient" : "settings");
  }

  function fetchSettings(): void {
    setLoadError(null);
    void settingsPort()
      .phoneAccess.getAlertSettings()
      .then((settings) => {
        current = settings;
        setSaved(settings);
        for (const field of ALERT_TEXTS) void commitText(field);
      })
      .catch((failure: unknown) => setLoadError(failureText(failure, "error.connector.phoneAlertSettingsFailed")));
  }

  whileSettingsTabActive(() => {
    shown = true;
    const phone = settingsPort().phoneAccess;
    fetchSettings();
    void phone
      .getStatus()
      .then((status) => setPushDevices(status.pushDevices))
      .catch((failure: unknown) => setError("settings", failureText(failure, "error.connector.phoneAccessFailed")));
    const unsubscribe = phone.onChanged((status) => setPushDevices(status.pushDevices));
    return () => {
      shown = false;
      for (const field of ALERT_TEXTS) void commitText(field);
      commitToken();
      unsubscribe();
    };
  });

  async function test(channel: PhoneAlertChannel): Promise<void> {
    setTesting(true);
    try {
      await queue;
      const fields: readonly AlertField[] = channel === "ntfy" ? ["server", "topic", "token"] : ["recipient"];
      if (channel !== "push" && fields.some((field) => refused.has(field))) return;
      const report = await settingsPort().phoneAccess.sendTestAlert({ channel });
      const result = report.deliveries.find((entry) => entry.channel === channel);
      if (result?.outcome === "sent") actionToast.success(i18n.t("settings.alerts.testSent"));
      else actionToast.error(result?.detail ?? i18n.t("settings.alerts.testFailed"));
    } catch (failure) {
      actionToast.error(failureText(failure, "settings.alerts.testFailed"));
    } finally {
      setTesting(false);
    }
  }

  const textField = (field: AlertText) => ({
    ref: (element: HTMLInputElement) => {
      inputs[field] = element;
    },
    onValueChange: (text: string) => keepText(field, text),
    onBlur: () => void commitText(field),
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === "Enter" && !event.isComposing) void commitText(field);
    },
  });

  const fieldErrors = (fields: readonly AlertField[]) => (
    <For each={fields.filter((field) => errors()[field])}>
      {(field) => <ItemDescription role="alert">{errors()[field]}</ItemDescription>}
    </For>
  );

  const testButton = (channel: PhoneAlertChannel) => (
    <Button variant="outline" size="sm" type="button" disabled={testing()} onClick={() => void test(channel)}>
      {i18n.t("settings.alerts.test")}
    </Button>
  );

  return (
    <Show
      when={draft()}
      fallback={
        <Show when={loadError()} fallback={<div class="settings-section-pending" aria-busy="true" />}>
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
              onChange={(checked) => change((input) => ({ ...input, showDetails: checked }))}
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
                      onChange={(checked) =>
                        change((input) => ({ ...input, kinds: { ...input.kinds, [kind]: checked } }))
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
                  onChange={(checked) => change((input) => ({ ...input, push: { enabled: checked } }))}
                  label={i18n.t("settings.alerts.push.title")}
                  description={i18n.t("settings.alerts.push.description")}
                />
                <ItemDescription role="status">
                  {i18n.t("settings.alerts.push.devices", { count: pushDevices() })}
                </ItemDescription>
                <ItemActions>{testButton("push")}</ItemActions>
              </ItemContent>
            </Item>
            <Item class="settings-modal-row">
              <ItemContent>
                <SwitchField
                  data-settings-row="settings.alerts.ntfy.title"
                  checked={draft().ntfy.enabled}
                  onChange={switchNtfy}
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
                  value={texts().server ?? draft().ntfy.serverUrl}
                  invalid={errors().server !== undefined}
                  {...textField("server")}
                />
                <Input
                  type="text"
                  size="sm"
                  autocomplete="off"
                  spellcheck={false}
                  maxlength={TEXT_LIMIT}
                  aria-label={i18n.t("settings.alerts.ntfy.topic")}
                  placeholder={i18n.t("settings.alerts.ntfy.topic")}
                  value={texts().topic ?? draft().ntfy.topic}
                  invalid={errors().topic !== undefined}
                  {...textField("topic")}
                />
                <Input
                  type="password"
                  size="sm"
                  autocomplete="off"
                  spellcheck={false}
                  maxlength={TOKEN_LIMIT}
                  aria-label={i18n.t("settings.alerts.ntfy.token")}
                  placeholder={
                    saved()?.ntfy.hasToken
                      ? i18n.t("settings.alerts.ntfy.tokenSaved")
                      : i18n.t("settings.alerts.ntfy.token")
                  }
                  value={token()}
                  onValueChange={typeToken}
                  onBlur={commitToken}
                  onKeyDown={(event: KeyboardEvent) => {
                    if (event.key === "Enter" && !event.isComposing) commitToken();
                  }}
                />
                <SwitchField
                  checked={draft().ntfy.showDetails}
                  onChange={(checked) =>
                    change((input) => ({ ...input, ntfy: { ...input.ntfy, showDetails: checked } }))
                  }
                  label={i18n.t("settings.alerts.ntfy.showDetails")}
                />
                {fieldErrors(["server", "topic", "token"])}
                <ItemActions>
                  <Show when={saved()?.ntfy.hasToken}>
                    <Button variant="ghost" size="sm" type="button" onClick={() => void saveToken(null)}>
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
                  onChange={switchIMessage}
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
                  value={texts().recipient ?? draft().imessage.recipient}
                  invalid={errors().recipient !== undefined}
                  {...textField("recipient")}
                />
                <SwitchField
                  checked={draft().imessage.onlyWhenPushFails}
                  onChange={(checked) =>
                    change((input) => ({ ...input, imessage: { ...input.imessage, onlyWhenPushFails: checked } }))
                  }
                  label={i18n.t("settings.alerts.imessage.onlyWhenPushFails")}
                />
                {fieldErrors(["recipient"])}
                <ItemActions>{testButton("imessage")}</ItemActions>
              </ItemContent>
            </Item>
            <Show when={errors().settings}>
              {(message) => (
                <Item class="settings-modal-row">
                  <ItemContent>
                    <ItemDescription role="alert">{message()}</ItemDescription>
                  </ItemContent>
                </Item>
              )}
            </Show>
          </ItemGroup>
        </SettingsSection>
      )}
    </Show>
  );
}
