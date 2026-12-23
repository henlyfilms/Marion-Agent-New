import type { ComputerSummary, ComputersOverview, PhoneAccessStatus } from "@marion/contracts/ipc";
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
} from "@marion/ui";
import { createSignal, For, Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { useI18n } from "../../i18n-context";
import { useServers } from "../servers/servers-context";
import { settingsPort } from "./settings-port";
import { whileSettingsTabActive } from "./settings-tab-activity";

function ComputerPhoneRow(props: { computer: ComputerSummary }) {
  const i18n = useI18n();
  const [status, setStatus] = createSignal<PhoneAccessStatus | null>(null);
  const [shown, setShown] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const phone = () => settingsPort().computers.phoneAccess(props.computer.id);
  const show = async () => {
    setBusy(true);
    try {
      let next = await phone().getStatus();
      if (!next.enabled) next = await phone().setEnabled({ enabled: true });
      if (next.tailscale === "not-linked") next = await phone().linkTailscale();
      setStatus(next);
      setShown(true);
    } catch (error) {
      actionToast.error(error instanceof Error ? error.message : i18n.t("error.connector.phoneAccessFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Item class="settings-modal-row">
      <ItemContent>
        <ItemTitle>{i18n.t("server.computers.phone.title")}</ItemTitle>
        <ItemDescription>{i18n.t("server.computers.phone.description", { name: props.computer.name })}</ItemDescription>
        <Show when={shown()}>
          <Show
            when={status()?.pairingUrl}
            fallback={
              <ItemDescription role="status">
                {i18n.t("server.computers.phone.noTailscale", { name: props.computer.name })}
              </ItemDescription>
            }
          >
            {(url) => (
              <div class="phone-access-pairing">
                <div class="phone-access-qr">
                  <QrCode value={url()} label={i18n.t("settings.connections.phoneAccess.qrLabel")} />
                </div>
              </div>
            )}
          </Show>
        </Show>
      </ItemContent>
      <ItemActions>
        <Button
          variant="outline"
          size="sm"
          type="button"
          disabled={busy()}
          onClick={() => (shown() ? setShown(false) : void show())}
        >
          {i18n.t(shown() ? "server.computers.phone.hide" : "server.computers.phone.show")}
        </Button>
      </ItemActions>
    </Item>
  );
}

export function SettingsComputersTab() {
  const i18n = useI18n();
  const { computers, applyOverview } = useServers();
  const [busy, setBusy] = createSignal<string | null>(null);

  whileSettingsTabActive(() => {
    void settingsPort()
      .computers.list()
      .then(applyOverview, () => undefined);
    return () => undefined;
  });

  const run = async (key: string, action: () => Promise<ComputersOverview>) => {
    setBusy(key);
    try {
      applyOverview(await action());
    } catch (error) {
      actionToast.error(error instanceof Error ? error.message : i18n.t("server.computers.changeFailed"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <SettingsSection title={i18n.t("server.computers.title")}>
      <ItemGroup class="settings-modal-card">
        <Item data-settings-row="server.computers.title" class="settings-modal-row">
          <ItemContent>
            <ItemDescription>{i18n.t("server.computers.description")}</ItemDescription>
          </ItemContent>
        </Item>
        <For each={computers().computers}>
          {(computer) => (
            <>
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemTitle>{computer.name}</ItemTitle>
                  <ItemDescription role="status">{i18n.t(`server.computers.state.${computer.state}`)}</ItemDescription>
                  <Show when={computer.problem}>{(problem) => <ItemDescription>{problem()}</ItemDescription>}</Show>
                </ItemContent>
                <ItemActions>
                  <Show when={computer.state === "offline"}>
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      disabled={busy() !== null}
                      onClick={() => void run(computer.id, () => settingsPort().computers.reconnect(computer.id))}
                    >
                      {i18n.t("server.computers.retry")}
                    </Button>
                  </Show>
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled={busy() !== null}
                    onClick={() => void run(computer.id, () => settingsPort().computers.remove(computer.id))}
                  >
                    {i18n.t("server.computers.remove")}
                  </Button>
                </ItemActions>
              </Item>
              <Show when={computer.state === "online"}>
                <ComputerPhoneRow computer={computer} />
              </Show>
            </>
          )}
        </For>
        <For
          each={computers().available}
          fallback={
            <Show when={computers().computers.length === 0}>
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemDescription>{i18n.t("server.computers.empty")}</ItemDescription>
                </ItemContent>
              </Item>
            </Show>
          }
        >
          {(host) => (
            <Item class="settings-modal-row">
              <ItemContent>
                <ItemTitle>{host}</ItemTitle>
              </ItemContent>
              <ItemActions>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  disabled={busy() !== null}
                  onClick={() => void run(host, () => settingsPort().computers.add({ host, name: host.toUpperCase() }))}
                >
                  {i18n.t(busy() === host ? "server.computers.adding" : "server.computers.add")}
                </Button>
              </ItemActions>
            </Item>
          )}
        </For>
      </ItemGroup>
    </SettingsSection>
  );
}
