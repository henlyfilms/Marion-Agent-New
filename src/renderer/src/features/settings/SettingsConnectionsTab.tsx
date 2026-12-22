import {
  COMPOSIO_CONNECT_URL,
  MARION_LIFE_KEY_LIMIT,
  type MarionLifeState,
  type SetMarionLifeOptionsInput,
} from "@marion/contracts/ipc";
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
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
  TriangleAlert,
} from "@marion/ui";
import { createSignal, Show } from "solid-js";
import { useI18n } from "../../i18n-context";
import { MessagingGatewaysSection } from "./MessagingGatewaysSection";
import { SettingsLoadError } from "./SettingsLoadError";
import { settingsPort } from "./settings-port";
import { loadWhileSettingsTabActive } from "./settings-tab-load";
import { WebhookRelaySection } from "./WebhookRelaySection";

export function SettingsConnectionsTab(props: { selectMount?: HTMLElement | undefined }) {
  const i18n = useI18n();
  const [state, setState] = createSignal<MarionLifeState | null>(null);
  const [keyDraft, setKeyDraft] = createSignal("");
  const [testNote, setTestNote] = createSignal<string | null>(null);
  const [composioUrl, setComposioUrl] = createSignal(COMPOSIO_CONNECT_URL);
  const [composioKey, setComposioKey] = createSignal("");
  const [composioNote, setComposioNote] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);

  const life = loadWhileSettingsTabActive({
    read: () => settingsPort().marionLife.get(),
    show: setState,
    follow: (changed) =>
      settingsPort().marionLife.onChanged((next) => {
        setState(next);
        changed();
      }),
    failed: () => i18n.t("settings.connections.marionLife.loadFailed"),
  });

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    try {
      await action();
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : i18n.t("settings.models.saveFailed"));
    } finally {
      setBusy(false);
    }
  }

  const saveKey = (key: string | null) =>
    run(async () => {
      setState(await settingsPort().marionLife.setKey({ key }));
      setKeyDraft("");
      setTestNote(null);
    });

  const setOptions = (input: SetMarionLifeOptionsInput) =>
    run(async () => {
      setState(await settingsPort().marionLife.setOptions(input));
    });

  const test = () =>
    run(async () => {
      const result = await settingsPort().marionLife.test();
      setTestNote(
        result.ok
          ? i18n.t("settings.connections.marionLife.test.ok", { count: result.toolCount })
          : (result.error ?? null),
      );
    });

  const syncNow = () =>
    run(async () => {
      setState(await settingsPort().marionLife.syncNow());
    });

  const addComposio = () =>
    run(async () => {
      await settingsPort().marionLife.addComposio({ url: composioUrl(), apiKey: composioKey() });
      setComposioKey("");
      setComposioNote(i18n.t("settings.connections.composio.added"));
    });

  return (
    <>
      <Show when={life.error()}>{(message) => <SettingsLoadError message={message()} onRetry={life.retry} />}</Show>
      <Show when={state()}>
        {(current) => (
          <>
            <SettingsSection title={i18n.t("settings.connections.marionLife.title")}>
              <ItemGroup class="settings-modal-card">
                <Item data-settings-row="settings.connections.marionLife.key.title" class="settings-modal-row">
                  <ItemContent>
                    <ItemTitle>{i18n.t("settings.connections.marionLife.key.title")}</ItemTitle>
                    <ItemDescription>
                      <Show
                        when={current().hasKey}
                        fallback={i18n.t("settings.connections.marionLife.key.description")}
                      >
                        {i18n.t("settings.connections.marionLife.key.saved")}
                      </Show>
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Show
                      when={current().hasKey}
                      fallback={
                        <>
                          <Input
                            type="password"
                            size="sm"
                            autocomplete="off"
                            spellcheck={false}
                            maxlength={MARION_LIFE_KEY_LIMIT}
                            aria-label={i18n.t("settings.connections.marionLife.key.title")}
                            placeholder={i18n.t("settings.connections.marionLife.key.placeholder")}
                            value={keyDraft()}
                            disabled={busy()}
                            onValueChange={setKeyDraft}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" && keyDraft().trim()) void saveKey(keyDraft());
                            }}
                          />
                          <Button
                            variant="outline"
                            size="sm"
                            type="button"
                            disabled={busy() || !keyDraft().trim()}
                            onClick={() => void saveKey(keyDraft())}
                          >
                            {i18n.t("settings.connections.marionLife.key.save")}
                          </Button>
                        </>
                      }
                    >
                      <Button
                        variant="outline"
                        size="sm"
                        type="button"
                        disabled={busy()}
                        onClick={() => void saveKey(null)}
                      >
                        {i18n.t("settings.connections.marionLife.key.remove")}
                      </Button>
                    </Show>
                  </ItemActions>
                </Item>
                <SwitchField
                  data-settings-row="settings.connections.marionLife.enabled.title"
                  checked={current().enabled}
                  disabled={busy() || !current().hasKey}
                  onChange={(checked) => void setOptions({ enabled: checked })}
                  label={i18n.t("settings.connections.marionLife.enabled.title")}
                  description={i18n.t("settings.connections.marionLife.enabled.description")}
                />
                <Item data-settings-row="settings.connections.marionLife.test.title" class="settings-modal-row">
                  <ItemContent>
                    <ItemTitle>{i18n.t("settings.connections.marionLife.test.title")}</ItemTitle>
                    <ItemDescription>
                      {testNote() ?? i18n.t("settings.connections.marionLife.test.description")}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      disabled={busy() || !current().hasKey}
                      onClick={() => void test()}
                    >
                      {i18n.t("settings.connections.marionLife.test.button")}
                    </Button>
                  </ItemActions>
                </Item>
                <Item data-settings-row="settings.connections.marionLife.access.title" class="settings-modal-row">
                  <ItemContent>
                    <ItemTitle>{i18n.t("settings.connections.marionLife.access.title")}</ItemTitle>
                    <ItemDescription>{i18n.t("settings.connections.marionLife.access.description")}</ItemDescription>
                  </ItemContent>
                </Item>
                <SwitchField
                  data-settings-row="settings.connections.marionLife.outbox.title"
                  checked={current().outboxEnabled}
                  disabled={busy() || !current().hasKey}
                  onChange={(checked) => void setOptions({ outboxEnabled: checked })}
                  label={i18n.t("settings.connections.marionLife.outbox.title")}
                  description={i18n.t("settings.connections.marionLife.outbox.description")}
                />
                <Show when={current().outboxEnabled}>
                  <Item class="settings-modal-row">
                    <ItemContent>
                      <ItemDescription>
                        {i18n.t("settings.connections.marionLife.outbox.status", {
                          sessions: current().outbox.pendingSessions,
                          deleted: current().outbox.pendingDeleted,
                          sent: current().outbox.sentSessions + current().outbox.sentDeleted,
                        })}
                      </ItemDescription>
                      <Show when={current().outbox.lastError}>
                        {(lastError) => <ItemDescription>{lastError()}</ItemDescription>}
                      </Show>
                    </ItemContent>
                    <ItemActions>
                      <Button
                        variant="outline"
                        size="sm"
                        type="button"
                        disabled={busy() || !current().enabled}
                        onClick={() => void syncNow()}
                      >
                        {i18n.t("settings.connections.marionLife.outbox.sync")}
                      </Button>
                    </ItemActions>
                  </Item>
                </Show>
                <SwitchField
                  data-settings-row="settings.connections.marionLife.heartbeat.title"
                  checked={current().heartbeatEnabled}
                  disabled={busy() || !current().heartbeatAvailable}
                  onChange={(checked) => void setOptions({ heartbeatEnabled: checked })}
                  label={i18n.t("settings.connections.marionLife.heartbeat.title")}
                  description={i18n.t("settings.connections.marionLife.heartbeat.description")}
                />
              </ItemGroup>
            </SettingsSection>
            <SettingsSection title={i18n.t("settings.connections.composio.title")}>
              <ItemGroup class="settings-modal-card">
                <Item data-settings-row="settings.connections.composio.title" class="settings-modal-row">
                  <ItemContent>
                    <ItemTitle>{i18n.t("settings.connections.composio.title")}</ItemTitle>
                    <ItemDescription>
                      {composioNote() ?? i18n.t("settings.connections.composio.description")}
                    </ItemDescription>
                  </ItemContent>
                </Item>
                <Item class="settings-modal-row">
                  <ItemContent>
                    <Input
                      type="url"
                      size="sm"
                      autocomplete="off"
                      spellcheck={false}
                      aria-label={i18n.t("settings.connections.composio.url")}
                      placeholder={i18n.t("settings.connections.composio.url")}
                      value={composioUrl()}
                      disabled={busy()}
                      onValueChange={setComposioUrl}
                    />
                    <Input
                      type="password"
                      size="sm"
                      autocomplete="off"
                      spellcheck={false}
                      aria-label={i18n.t("settings.connections.composio.key")}
                      placeholder={i18n.t("settings.connections.composio.key")}
                      value={composioKey()}
                      disabled={busy()}
                      onValueChange={setComposioKey}
                    />
                  </ItemContent>
                  <ItemActions>
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      disabled={busy() || !composioUrl().trim()}
                      onClick={() => void addComposio()}
                    >
                      {i18n.t("settings.connections.composio.add")}
                    </Button>
                  </ItemActions>
                </Item>
              </ItemGroup>
            </SettingsSection>
          </>
        )}
      </Show>
      <Show when={state() !== null || life.error() !== null}>
        <MessagingGatewaysSection onError={setError} selectMount={props.selectMount} />
        <WebhookRelaySection onError={setError} />
        <Show when={error()}>
          {(message) => (
            <Alert tone="danger" role="alert">
              <AlertIcon>
                <TriangleAlert aria-hidden="true" />
              </AlertIcon>
              <AlertContent>
                <AlertDescription>{message()}</AlertDescription>
              </AlertContent>
            </Alert>
          )}
        </Show>
      </Show>
    </>
  );
}
