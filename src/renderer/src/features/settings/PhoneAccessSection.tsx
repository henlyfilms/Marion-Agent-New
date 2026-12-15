import type { PhoneAccessStatus, PhoneAccessTailscaleState, PhoneShortCode } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  Button,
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
import { createEffect, createStore, For, onSettled, Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { useI18n } from "../../i18n-context";
import { settingsPort } from "./settings-port";
import "./phone-access.css";

const TAILSCALE_TEXT = {
  "not-installed": "settings.phone.state.missing",
  "not-connected": "settings.phone.state.signedOut",
  "not-linked": "settings.connections.phoneAccess.status.notLinked",
  linked: "settings.phone.state.ready",
} as const satisfies Record<PhoneAccessTailscaleState, AppTextKey>;

const INSTALL_STEPS = [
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
      .then(show)
      .catch((failure: unknown) =>
        props.onError(failure instanceof Error ? failure.message : i18n.t("error.connector.phoneAccessFailed")),
      );
  }

  onSettled(() => {
    refresh();
    const stop = settingsPort().phoneAccess.onChanged(show);
    const timer = window.setInterval(refresh, STATUS_REFRESH_MS);
    return () => {
      window.clearInterval(timer);
      stop();
    };
  });

  createEffect(
    () => form.status?.shortCode?.expiresAt ?? null,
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
    <SettingsSection title={i18n.t("settings.connections.phoneAccess.title")}>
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
            <Show when={enabled() && form.status}>
              {(status) => (
                <ItemDescription>
                  {i18n.t("settings.phone.devices", {
                    open: String(status().connectedDevices),
                    push: String(status().pushDevices),
                  })}
                </ItemDescription>
              )}
            </Show>
          </ItemContent>
          <Show when={needsLink()}>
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
          </Show>
        </Item>
        <Show when={form.status?.pairingUrl}>
          {(pairingUrl) => (
            <>
              <Item class="settings-modal-row phone-access-pairing-row">
                <ItemContent class="phone-access-pairing">
                  <div class="phone-access-qr">
                    <QrCode value={pairingUrl()} label={i18n.t("settings.connections.phoneAccess.qrLabel")} />
                    <ItemDescription>{i18n.t("settings.phone.linkHint")}</ItemDescription>
                  </div>
                  <Show when={form.status?.shortCode}>
                    {(shortCode) => <PhoneShortCodeView shortCode={shortCode()} />}
                  </Show>
                </ItemContent>
                <ItemActions>
                  <Button variant="outline" size="sm" type="button" onClick={() => void copyLink(pairingUrl())}>
                    {i18n.t("settings.connections.phoneAccess.copy")}
                  </Button>
                </ItemActions>
              </Item>
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemTitle>{i18n.t("settings.phone.install.title")}</ItemTitle>
                  <ol class="phone-access-steps">
                    <For each={INSTALL_STEPS}>{(step) => <li>{i18n.t(step)}</li>}</For>
                  </ol>
                </ItemContent>
              </Item>
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemTitle>{i18n.t("settings.connections.phoneAccess.reset")}</ItemTitle>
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

function PhoneShortCodeView(props: { shortCode: PhoneShortCode }) {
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
