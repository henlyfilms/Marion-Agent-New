import type { PhoneAccessStatus, PhoneAccessTailscaleState } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import {
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  QrCode,
  SettingsSection,
  SwitchField,
} from "@marion/ui";
import { createStore, onSettled, Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { useI18n } from "../../i18n-context";
import { settingsPort } from "./settings-port";

const TAILSCALE_TEXT = {
  "not-installed": "settings.connections.phoneAccess.status.notInstalled",
  "not-connected": "settings.connections.phoneAccess.status.notConnected",
  "not-linked": "settings.connections.phoneAccess.status.notLinked",
  linked: "settings.connections.phoneAccess.status.linked",
} as const satisfies Record<PhoneAccessTailscaleState, AppTextKey>;

interface PhoneAccessFormState {
  status: PhoneAccessStatus | null;
  busy: boolean;
}

export function PhoneAccessSection(props: { onError: (message: string | null) => void }) {
  const i18n = useI18n();
  const [form, setForm] = createStore<PhoneAccessFormState>({ status: null, busy: false });

  function show(status: PhoneAccessStatus): void {
    setForm((state) => {
      state.status = status;
    });
  }

  onSettled(() => {
    let active = true;
    const phone = settingsPort().phoneAccess;
    void phone.getStatus().then((status) => {
      if (active) show(status);
    });
    const stop = phone.onChanged(show);
    return () => {
      active = false;
      stop();
    };
  });

  async function run(action: () => Promise<PhoneAccessStatus>): Promise<void> {
    setForm((state) => {
      state.busy = true;
    });
    try {
      show(await action());
      props.onError(null);
    } catch (failure) {
      props.onError(failure instanceof Error ? failure.message : i18n.t("error.connector.phoneAccessFailed"));
    } finally {
      setForm((state) => {
        state.busy = false;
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

  return (
    <SettingsSection title={i18n.t("settings.connections.phoneAccess.title")}>
      <ItemGroup class="settings-modal-card">
        <Item data-settings-row="settings.connections.phoneAccess.title" class="settings-modal-row">
          <ItemContent>
            <SwitchField
              checked={enabled()}
              disabled={form.busy || form.status === null}
              onChange={(checked) => void run(() => settingsPort().phoneAccess.setEnabled({ enabled: checked }))}
              label={i18n.t("settings.connections.phoneAccess.title")}
              description={i18n.t("settings.connections.phoneAccess.description")}
            />
          </ItemContent>
        </Item>
        <Show when={enabled()}>
          <Item class="settings-modal-row">
            <ItemContent>
              <ItemDescription role="status">
                {i18n.t(TAILSCALE_TEXT[form.status?.tailscale ?? "not-installed"])}
              </ItemDescription>
              <Show when={(form.status?.connectedDevices ?? 0) > 0}>
                <ItemDescription>
                  {i18n.t("settings.connections.phoneAccess.connected", {
                    count: form.status?.connectedDevices ?? 0,
                  })}
                </ItemDescription>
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
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemDescription>{i18n.t("settings.connections.phoneAccess.help")}</ItemDescription>
                  <QrCode value={pairingUrl()} label={i18n.t("settings.connections.phoneAccess.qrLabel")} />
                  <ItemDescription>{form.status?.url}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button variant="outline" size="sm" type="button" onClick={() => void copyLink(pairingUrl())}>
                    {i18n.t("settings.connections.phoneAccess.copy")}
                  </Button>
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
            )}
          </Show>
        </Show>
      </ItemGroup>
    </SettingsSection>
  );
}
