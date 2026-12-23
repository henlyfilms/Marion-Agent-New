import {
  PHONE_ALERTS_CHANGED_EVENT,
  PHONE_ENABLE_ALERTS_EVENT,
  PHONE_UNPAIR_PATH,
  type PhoneAccessStatus,
  type PhoneAccessTailscaleState,
  type PhoneShortCode,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  Button,
  ConfirmDialog,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  QrCode,
  SettingsSection,
  SwitchField,
} from "@marion/ui";
import { createEffect, createSignal, createStore, For, onSettled, Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { useI18n } from "../../i18n-context";
import { settingsPort } from "./settings-port";
import { useSettingsTabActive, whileSettingsTabActive } from "./settings-tab-activity";

const TAILSCALE_TEXT = {
  "not-installed": "settings.phone.state.missing",
  "not-connected": "settings.phone.state.signedOut",
  "not-linked": "settings.connections.phoneAccess.status.notLinked",
  linked: "settings.phone.state.ready",
} as const satisfies Record<PhoneAccessTailscaleState, AppTextKey>;

const INSTALL_STEPS = [
  "settings.phone.install.tailscale",
  "settings.phone.install.scan",
  "settings.phone.install.add",
  "settings.phone.install.code",
  "settings.phone.install.allow",
] as const satisfies readonly AppTextKey[];

const STATUS_REFRESH_MS = 60_000;
const CODE_REFRESH_MARGIN_MS = 500;

interface PhoneAccessFormState {
  status: PhoneAccessStatus | null;
  busy: boolean;
  turningOn: boolean;
}

function groupedDigits(code: string): string {
  return `${code.slice(0, 4)} ${code.slice(4)}`;
}

export function PhoneAccessSection(props: { onError: (message: string | null) => void }) {
  return (
    <Show when={document.documentElement.dataset.marionPhone !== undefined} fallback={<MacPhoneAccess {...props} />}>
      <ThisPhoneSection onError={props.onError} />
    </Show>
  );
}

function MacPhoneAccess(props: { onError: (message: string | null) => void }) {
  const i18n = useI18n();
  const [form, setForm] = createStore<PhoneAccessFormState>({
    status: null,
    busy: false,
    turningOn: false,
  });

  function show(status: PhoneAccessStatus): void {
    setForm((state) => {
      state.status = status;
    });
  }

  function refresh(): void {
    void settingsPort()
      .phoneAccess.getStatus()
      .then((status) => {
        show(status);
        props.onError(null);
      })
      .catch((failure: unknown) =>
        props.onError(failure instanceof Error ? failure.message : i18n.t("error.connector.phoneAccessFailed")),
      );
  }

  const tabActive = useSettingsTabActive();
  whileSettingsTabActive(() => {
    refresh();
    const stop = settingsPort().phoneAccess.onChanged(show);
    const timer = window.setInterval(refresh, STATUS_REFRESH_MS);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  });

  createEffect(
    () => (tabActive() ? (form.status?.shortCode?.expiresAt ?? null) : null),
    (expiresAt) => {
      if (expiresAt === null) return;
      const timer = window.setTimeout(refresh, Math.max(0, expiresAt - Date.now()) + CODE_REFRESH_MARGIN_MS);
      return () => window.clearTimeout(timer);
    },
  );

  async function run(action: () => Promise<PhoneAccessStatus>, turningOn = false): Promise<void> {
    setForm((state) => {
      state.busy = true;
      state.turningOn = turningOn;
    });
    try {
      show(await action());
      props.onError(null);
    } catch (failure) {
      props.onError(failure instanceof Error ? failure.message : i18n.t("error.connector.phoneAccessFailed"));
    } finally {
      setForm((state) => {
        state.busy = false;
        state.turningOn = false;
      });
    }
  }

  async function copyLink(link: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(link);
      actionToast.success(i18n.t("settings.connections.phoneAccess.copied"));
    } catch {
      actionToast.error(i18n.t("settings.connections.phoneAccess.copyFailed"));
    }
  }

  const enabled = () => form.status?.enabled === true;
  const needsLink = () => enabled() && form.status?.tailscale !== "linked";
  const stateText = (): string => {
    const status = form.status;
    if (status === null || form.turningOn) return i18n.t("settings.phone.state.starting");
    if (!status.enabled) return i18n.t("settings.phone.state.off");
    if (!status.serving) return i18n.t("settings.phone.state.starting");
    return i18n.t(TAILSCALE_TEXT[status.tailscale]);
  };

  return (
    <SettingsSection title={i18n.t("settings.phone.section")}>
      <ItemGroup class="settings-modal-card">
        <Item data-settings-row="settings.connections.phoneAccess.title" class="settings-modal-row">
          <ItemContent>
            <SwitchField
              checked={enabled()}
              disabled={form.busy || form.status === null}
              onChange={(checked) =>
                void run(() => settingsPort().phoneAccess.setEnabled({ enabled: checked }), checked)
              }
              label={i18n.t("settings.connections.phoneAccess.title")}
              description={i18n.t("settings.connections.phoneAccess.description")}
            />
            <ItemDescription role="status">{stateText()}</ItemDescription>
          </ItemContent>
        </Item>
        <Show when={needsLink()}>
          <Item class="settings-modal-row">
            <ItemContent>
              <ItemTitle>{i18n.t("settings.phone.tailscale.title")}</ItemTitle>
              <ItemDescription>{i18n.t("settings.phone.tailscale.description")}</ItemDescription>
            </ItemContent>
            <ItemActions>
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={form.busy}
                onClick={() => void run(() => settingsPort().phoneAccess.linkTailscale())}
              >
                {i18n.t("settings.connections.phoneAccess.link")}
              </Button>
            </ItemActions>
          </Item>
        </Show>
        <Show when={enabled() ? form.status : null}>
          {(status) => (
            <>
              <Item data-settings-row="settings.phone.marionCode.title" class="settings-modal-row">
                <ItemContent>
                  <SwitchField
                    checked={status().marionCode}
                    disabled={form.busy}
                    onChange={(checked) =>
                      void run(() =>
                        settingsPort().phoneAccess.setMarionCode({
                          enabled: checked,
                          terminal: checked && status().marionCodeTerminal,
                        }),
                      )
                    }
                    label={i18n.t("settings.phone.marionCode.title")}
                    description={i18n.t("settings.phone.marionCode.description")}
                  />
                </ItemContent>
              </Item>
              <Show when={status().marionCode}>
                <Item data-settings-row="settings.phone.terminal.title" class="settings-modal-row">
                  <ItemContent>
                    <SwitchField
                      checked={status().marionCodeTerminal}
                      disabled={form.busy}
                      onChange={(checked) =>
                        void run(() => settingsPort().phoneAccess.setMarionCode({ enabled: true, terminal: checked }))
                      }
                      label={i18n.t("settings.phone.terminal.title")}
                      description={i18n.t("settings.phone.terminal.description")}
                    />
                  </ItemContent>
                </Item>
              </Show>
            </>
          )}
        </Show>
        <Show when={enabled()}>
          <Item class="settings-modal-row">
            <ItemContent>
              <ItemTitle>{i18n.t("settings.phone.install.title")}</ItemTitle>
              <ol class="phone-access-steps">
                <For each={INSTALL_STEPS}>{(step) => <li>{i18n.t(step)}</li>}</For>
              </ol>
            </ItemContent>
          </Item>
        </Show>
        <Show when={form.status?.pairingUrl}>
          {(pairingUrl) => (
            <>
              <Item class="settings-modal-row phone-access-pairing-row">
                <ItemContent>
                  <div class="phone-access-pairing">
                    <div class="phone-access-qr">
                      <QrCode value={pairingUrl()} label={i18n.t("settings.connections.phoneAccess.qrLabel")} />
                    </div>
                    <Show when={form.status?.shortCode}>
                      {(shortCode) => <PhoneShortCodeView shortCode={shortCode()} />}
                    </Show>
                  </div>
                  <ItemDescription>{i18n.t("settings.phone.linkHint")}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button variant="outline" size="sm" type="button" onClick={() => void copyLink(pairingUrl())}>
                    {i18n.t("settings.connections.phoneAccess.copy")}
                  </Button>
                </ItemActions>
              </Item>
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemTitle>{i18n.t("settings.phone.paired.title")}</ItemTitle>
                  <ItemDescription>
                    {i18n.t("settings.phone.devices", {
                      open: String(form.status?.connectedDevices ?? 0),
                      push: String(form.status?.pushDevices ?? 0),
                    })}
                  </ItemDescription>
                  <ItemDescription>{form.status?.url}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled={form.busy}
                    onClick={() => void run(() => settingsPort().phoneAccess.resetPairing())}
                  >
                    {i18n.t("settings.connections.phoneAccess.reset")}
                  </Button>
                </ItemActions>
              </Item>
            </>
          )}
        </Show>
      </ItemGroup>
    </SettingsSection>
  );
}

type PhoneAlertState = "on" | "off" | "denied" | "install";

const PHONE_ALERT_TEXT = {
  on: "settings.phone.alerts.on",
  off: "settings.phone.alerts.off",
  denied: "settings.phone.alerts.denied",
  install: "settings.phone.alerts.install",
} as const satisfies Record<PhoneAlertState, AppTextKey>;

function isStandalone(): boolean {
  return (
    ("standalone" in navigator && navigator.standalone === true) ||
    window.matchMedia("(display-mode: standalone)").matches
  );
}

function phoneAlertState(): PhoneAlertState {
  if (!isStandalone() || !("Notification" in window)) return "install";
  if (Notification.permission === "granted") return "on";
  if (Notification.permission === "denied") return "denied";
  return "off";
}

async function forgetPushSubscription(): Promise<void> {
  if (phoneAlertState() !== "on" || !("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await settingsPort().phoneAccess.pushUnsubscribe({ endpoint: subscription.endpoint });
  await subscription.unsubscribe();
}

function ThisPhoneSection(props: { onError: (message: string | null) => void }) {
  const i18n = useI18n();
  const [alerts, setAlerts] = createSignal<PhoneAlertState>(phoneAlertState());
  const [confirming, setConfirming] = createSignal(false);

  onSettled(() => {
    const update = () => setAlerts(phoneAlertState());
    window.addEventListener(PHONE_ALERTS_CHANGED_EVENT, update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener(PHONE_ALERTS_CHANGED_EVENT, update);
      document.removeEventListener("visibilitychange", update);
    };
  });

  async function unpair(): Promise<void> {
    try {
      await forgetPushSubscription();
      const response = await fetch(PHONE_UNPAIR_PATH, { method: "POST", credentials: "same-origin" });
      if (!response.ok) throw new Error(i18n.t("settings.phone.this.unpairFailed"));
      window.location.assign("/pair");
    } catch (failure) {
      setConfirming(false);
      props.onError(failure instanceof Error ? failure.message : i18n.t("settings.phone.this.unpairFailed"));
    }
  }

  return (
    <SettingsSection title={i18n.t("settings.phone.this.title")}>
      <ItemGroup class="settings-modal-card">
        <Item class="settings-modal-row">
          <ItemContent>
            <ItemTitle>{i18n.t("settings.connections.phoneAccess.title")}</ItemTitle>
            <ItemDescription role="status">{i18n.t("settings.phone.this.paired")}</ItemDescription>
          </ItemContent>
        </Item>
        <Item class="settings-modal-row">
          <ItemContent>
            <ItemTitle>{i18n.t("settings.phone.alerts.title")}</ItemTitle>
            <ItemDescription role="status">{i18n.t(PHONE_ALERT_TEXT[alerts()])}</ItemDescription>
          </ItemContent>
          <Show when={alerts() === "off"}>
            <ItemActions>
              <Button
                variant="outline"
                size="sm"
                type="button"
                onClick={() => window.dispatchEvent(new Event(PHONE_ENABLE_ALERTS_EVENT))}
              >
                {i18n.t("settings.phone.alerts.turnOn")}
              </Button>
            </ItemActions>
          </Show>
        </Item>
        <Item class="settings-modal-row">
          <ItemContent>
            <ItemTitle>{i18n.t("settings.phone.this.unpair")}</ItemTitle>
            <ItemDescription>{i18n.t("settings.phone.this.unpairDescription")}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button variant="outline" size="sm" type="button" onClick={() => setConfirming(true)}>
              {i18n.t("settings.phone.this.unpair")}
            </Button>
          </ItemActions>
        </Item>
      </ItemGroup>
      <ConfirmDialog
        open={confirming()}
        onCancel={() => setConfirming(false)}
        title={i18n.t("settings.phone.this.unpairConfirm")}
        description={i18n.t("settings.phone.this.unpairDescription")}
        confirmLabel={i18n.t("settings.phone.this.unpair")}
        onConfirm={unpair}
      />
    </SettingsSection>
  );
}

export function PhoneShortCodeView(props: { shortCode: PhoneShortCode }) {
  const i18n = useI18n();
  const digits = () => groupedDigits(props.shortCode.code);
  return (
    <div class="phone-access-code">
      <ItemTitle>{i18n.t("settings.phone.code.title")}</ItemTitle>
      <output class="phone-access-code-digits" aria-label={i18n.t("settings.phone.code.label", { code: digits() })}>
        {digits()}
      </output>
      <ItemDescription>{i18n.t("settings.phone.code.hint")}</ItemDescription>
    </div>
  );
}
