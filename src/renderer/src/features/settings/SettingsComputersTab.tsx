import {
  type ComputerLinkState,
  type ComputerSummary,
  type ComputersOverview,
  type ComputerUpdate,
  MAC_STEPS_SETTINGS,
  type MacStepsSetting,
  type PhoneAccessStatus,
} from "@marion/contracts/ipc";
import {
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  QrCode,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  SettingsSection,
} from "@marion/ui";
import { createEffect, createSignal, For, Show } from "solid-js";
import { actionToast } from "../../action-toast";
import { useI18n } from "../../i18n-context";
import { useServers } from "../servers/servers-context";
import { PhoneShortCodeView } from "./PhoneAccessSection";
import { settingsPort } from "./settings-port";
import { whileSettingsTabActive } from "./settings-tab-activity";

const PHONE_CODE_REFRESH_MS = 10_000;

const KEEP_ON_COMMAND = "sudo loginctl enable-linger $USER";

const COMPUTER_STATE_LABEL = {
  online: "server.computers.state.online",
  connecting: "server.computers.state.connecting",
  offline: "server.computers.state.offline",
  installing: "server.computers.state.installing",
  failed: "server.computers.state.failed",
} as const satisfies Record<ComputerLinkState, string>;

const UPDATE_LABEL = {
  current: null,
  waiting: "server.computers.update.waiting",
  newer: "server.computers.update.newer",
  failed: "server.computers.update.failed",
} as const satisfies Record<ComputerUpdate, string | null>;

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
  createEffect(shown, (visible) => {
    if (!visible) return;
    const timer = window.setInterval(
      () =>
        void phone()
          .getStatus()
          .then(setStatus, () => undefined),
      PHONE_CODE_REFRESH_MS,
    );
    return () => window.clearInterval(timer);
  });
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
                <Show when={status()?.shortCode}>{(code) => <PhoneShortCodeView shortCode={code()} />}</Show>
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

const MAC_STEPS_LABEL = {
  ask: "server.macSteps.ask",
  without: "server.macSteps.without",
} as const;

function ComputerMacStepsRow(props: {
  computer: ComputerSummary;
  disabled: boolean;
  selectMount: HTMLElement | undefined;
  onChange: (setting: MacStepsSetting) => void;
}) {
  const i18n = useI18n();
  const titleId = () => `settings-mac-steps-${props.computer.id}`;
  return (
    <Item class="settings-modal-row">
      <ItemContent>
        <ItemTitle id={titleId()}>{i18n.t("server.macSteps.title")}</ItemTitle>
        <ItemDescription>
          {i18n.t(
            props.computer.macSteps === "without" ? "server.macSteps.withoutWarning" : "server.macSteps.description",
            { name: props.computer.name },
          )}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Select<MacStepsSetting>
          class="settings-modal-select"
          options={[...MAC_STEPS_SETTINGS]}
          value={props.computer.macSteps}
          onChange={(next) => next && next !== props.computer.macSteps && props.onChange(next)}
          disabled={props.disabled}
          placement="bottom-end"
          itemComponent={(selectProps) => (
            <SelectItem item={selectProps.item}>{i18n.t(MAC_STEPS_LABEL[selectProps.item.rawValue])}</SelectItem>
          )}
        >
          <SelectTrigger size="sm" aria-labelledby={titleId()}>
            <SelectValue<MacStepsSetting>>
              {(state) => {
                const setting = state.selectedOption();
                return setting && i18n.t(MAC_STEPS_LABEL[setting]);
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectContent mount={props.selectMount} />
        </Select>
      </ItemActions>
    </Item>
  );
}

export function SettingsComputersTab(props: { selectMount?: HTMLElement | undefined }) {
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
        <For each={computers().computers} keyed={({ id }) => id}>
          {(computer) => (
            <>
              <Item class="settings-modal-row">
                <ItemContent>
                  <ItemTitle>{computer().name}</ItemTitle>
                  <ItemDescription role="status">{i18n.t(COMPUTER_STATE_LABEL[computer().state])}</ItemDescription>
                  <Show when={computer().state === "online" && UPDATE_LABEL[computer().update]}>
                    {(label) => <ItemDescription>{i18n.t(label())}</ItemDescription>}
                  </Show>
                  <Show when={computer().state === "online" && !computer().staysOn}>
                    <ItemDescription>
                      {i18n.t("server.computers.staysOff")} <code>{KEEP_ON_COMMAND}</code>
                    </ItemDescription>
                  </Show>
                  <Show when={computer().problem}>{(problem) => <ItemDescription>{problem()}</ItemDescription>}</Show>
                </ItemContent>
                <ItemActions>
                  <Show when={computer().state === "offline"}>
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      disabled={busy() !== null}
                      onClick={() => void run(computer().id, () => settingsPort().computers.reconnect(computer().id))}
                    >
                      {i18n.t("server.computers.retry")}
                    </Button>
                  </Show>
                  <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled={busy() !== null}
                    onClick={() => void run(computer().id, () => settingsPort().computers.remove(computer().id))}
                  >
                    {i18n.t("server.computers.remove")}
                  </Button>
                </ItemActions>
              </Item>
              <ComputerMacStepsRow
                computer={computer()}
                selectMount={props.selectMount}
                disabled={busy() !== null}
                onChange={(setting) =>
                  void run(computer().id, () =>
                    settingsPort().computers.setMacSteps({ computerId: computer().id, setting }),
                  )
                }
              />
              <Show when={computer().state === "online"}>
                <ComputerPhoneRow computer={computer()} />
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
