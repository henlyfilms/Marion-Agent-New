import type { LinuxComputerLeftover, LinuxComputerOverview } from "@marion/contracts/ipc";
import {
  Alert,
  AlertActions,
  AlertContent,
  AlertDescription,
  AlertIcon,
  Button,
  ConfirmDialog,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  SettingsSection,
  TriangleAlert,
} from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal, For, Show } from "solid-js";
import { useI18n } from "../../i18n-context";
import { settingsPort } from "./settings-port";
import { whileSettingsTabActive } from "./settings-tab-activity";

const DOCKER_KEYS = {
  found: "settings.linuxComputer.docker.found",
  "not-running": "settings.linuxComputer.docker.notRunning",
  missing: "settings.linuxComputer.docker.missing",
} as const;

const IMAGE_KEYS = {
  unknown: "settings.linuxComputer.image.unknown",
  missing: "settings.linuxComputer.image.missing",
  ready: "settings.linuxComputer.image.ready",
  building: "settings.linuxComputer.image.building",
  failed: "settings.linuxComputer.image.failed",
} as const;

export function SettingsLinuxComputerTab() {
  const i18n = useI18n();
  const { format } = useText();
  const leftoverName = (leftover: LinuxComputerLeftover) =>
    leftover.agentName ?? i18n.t("settings.linuxComputer.leftovers.unknownAgent");
  const leftoverNameOf = (leftover: LinuxComputerLeftover | null) => (leftover ? leftoverName(leftover) : "");
  const leftoverDetail = (leftover: LinuxComputerLeftover) => {
    const day = (time: number) => format.date(time, { dateStyle: "medium" });
    if (leftover.deletedAt !== null)
      return i18n.t("settings.linuxComputer.leftovers.deletedOn", { date: day(leftover.deletedAt) });
    if (leftover.createdAt !== null)
      return i18n.t("settings.linuxComputer.leftovers.madeOn", { date: day(leftover.createdAt) });
    return i18n.t("settings.linuxComputer.leftovers.description");
  };
  const [overview, setOverview] = createSignal<LinuxComputerOverview | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [removing, setRemoving] = createSignal<LinuxComputerLeftover | null>(null);

  whileSettingsTabActive(() => {
    let active = true;
    const port = settingsPort();
    void port.linuxComputer
      .overview()
      .then((loaded) => {
        if (active) setOverview(loaded);
      })
      .catch((failure: unknown) => {
        if (active) setError(failure instanceof Error ? failure.message : i18n.t("settings.linuxComputer.failed"));
      });
    const stop = port.linuxComputer.onChanged((next) => setOverview(next));
    return () => {
      active = false;
      stop();
    };
  });

  async function run(action: () => Promise<LinuxComputerOverview>): Promise<void> {
    setBusy(true);
    try {
      setOverview(await action());
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : i18n.t("settings.linuxComputer.failed"));
    } finally {
      setBusy(false);
    }
  }

  const reload = () => run(() => settingsPort().linuxComputer.overview());

  const checking = () => (
    <SettingsSection title={i18n.t("settings.linuxComputer.title")}>
      <ItemGroup class="settings-modal-card" aria-busy={error() === null ? "true" : undefined}>
        <Item class="settings-modal-row">
          <ItemContent>
            <ItemTitle>{i18n.t("settings.linuxComputer.docker.title")}</ItemTitle>
            <ItemDescription>{i18n.t("settings.linuxComputer.checking")}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button variant="outline" size="sm" type="button" disabled>
              {i18n.t("settings.linuxComputer.docker.check")}
            </Button>
          </ItemActions>
        </Item>
        <Item class="settings-modal-row">
          <ItemContent>
            <ItemTitle>{i18n.t("settings.linuxComputer.image.title")}</ItemTitle>
            <ItemDescription>{i18n.t("settings.linuxComputer.checking")}</ItemDescription>
          </ItemContent>
          <ItemActions>
            <Button variant="outline" size="sm" type="button" disabled>
              {i18n.t("settings.linuxComputer.image.build")}
            </Button>
          </ItemActions>
        </Item>
        <Item class="settings-modal-row">
          <ItemContent>
            <ItemTitle>{i18n.t("settings.linuxComputer.about.title")}</ItemTitle>
            <ItemDescription>{i18n.t("settings.linuxComputer.about.description")}</ItemDescription>
          </ItemContent>
        </Item>
      </ItemGroup>
    </SettingsSection>
  );

  return (
    <>
      <Show when={overview()} fallback={checking()}>
        {(current) => (
          <>
            <SettingsSection title={i18n.t("settings.linuxComputer.title")}>
              <ItemGroup class="settings-modal-card">
                <Item data-settings-row="settings.linuxComputer.docker.title" class="settings-modal-row">
                  <ItemContent>
                    <ItemTitle>{i18n.t("settings.linuxComputer.docker.title")}</ItemTitle>
                    <ItemDescription>{i18n.t(DOCKER_KEYS[current().docker])}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button variant="outline" size="sm" type="button" disabled={busy()} onClick={() => void reload()}>
                      {i18n.t("settings.linuxComputer.docker.check")}
                    </Button>
                  </ItemActions>
                </Item>
                <Item data-settings-row="settings.linuxComputer.image.title" class="settings-modal-row">
                  <ItemContent>
                    <ItemTitle>{i18n.t("settings.linuxComputer.image.title")}</ItemTitle>
                    <ItemDescription>
                      {i18n.t(IMAGE_KEYS[current().image], { image: current().imageName })}
                    </ItemDescription>
                    <Show when={current().image === "building" ? current().progress : null}>
                      {(progress) => <ItemDescription>{progress()}</ItemDescription>}
                    </Show>
                    <Show when={current().error}>{(message) => <ItemDescription>{message()}</ItemDescription>}</Show>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      disabled={busy() || current().docker !== "found" || current().image === "building"}
                      onClick={() => void run(() => settingsPort().linuxComputer.buildImage())}
                    >
                      {current().image === "ready"
                        ? i18n.t("settings.linuxComputer.image.rebuild")
                        : i18n.t("settings.linuxComputer.image.build")}
                    </Button>
                  </ItemActions>
                </Item>
                <Item data-settings-row="settings.linuxComputer.about.title" class="settings-modal-row">
                  <ItemContent>
                    <ItemTitle>{i18n.t("settings.linuxComputer.about.title")}</ItemTitle>
                    <ItemDescription>{i18n.t("settings.linuxComputer.about.description")}</ItemDescription>
                  </ItemContent>
                </Item>
              </ItemGroup>
            </SettingsSection>
            <Show when={current().leftovers.length > 0}>
              <SettingsSection title={i18n.t("settings.linuxComputer.leftovers.title")}>
                <ItemGroup class="settings-modal-card">
                  <For each={current().leftovers}>
                    {(leftover) => (
                      <Item class="settings-modal-row" title={leftover.volume}>
                        <ItemContent>
                          <ItemTitle>{leftoverName(leftover)}</ItemTitle>
                          <ItemDescription>{leftoverDetail(leftover)}</ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <Button
                            variant="outline"
                            size="sm"
                            type="button"
                            disabled={busy()}
                            onClick={() => setRemoving(leftover)}
                          >
                            {i18n.t("settings.linuxComputer.leftovers.delete")}
                          </Button>
                        </ItemActions>
                      </Item>
                    )}
                  </For>
                </ItemGroup>
              </SettingsSection>
            </Show>
            <ConfirmDialog
              open={removing() !== null}
              onCancel={() => setRemoving(null)}
              title={i18n.t("settings.linuxComputer.leftovers.confirmTitle")}
              description={i18n.t("settings.linuxComputer.leftovers.confirmDescription", {
                name: leftoverNameOf(removing()),
              })}
              confirmLabel={i18n.t("settings.linuxComputer.leftovers.delete")}
              onConfirm={async () => {
                const target = removing();
                if (!target) return;
                await run(() => settingsPort().linuxComputer.removeLeftover({ agentId: target.agentId }));
                setRemoving(null);
              }}
            />
          </>
        )}
      </Show>
      <Show when={error()}>
        {(message) => (
          <Alert tone="danger" role="alert">
            <AlertIcon>
              <TriangleAlert aria-hidden="true" />
            </AlertIcon>
            <AlertContent>
              <AlertDescription>{message()}</AlertDescription>
            </AlertContent>
            <AlertActions>
              <Button type="button" variant="outline" size="sm" disabled={busy()} onClick={() => void reload()}>
                {i18n.t("common.retry")}
              </Button>
            </AlertActions>
          </Alert>
        )}
      </Show>
    </>
  );
}
