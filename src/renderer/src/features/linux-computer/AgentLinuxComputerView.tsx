import type {
  LinuxComputerAgentView,
  LinuxComputerControl,
  LinuxComputerFrame,
  SetLinuxComputerSettingsInput,
} from "@marion/contracts/ipc";
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
  Button,
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
  SwitchField,
  TriangleAlert,
} from "@marion/ui";
import { SettingsPanelContent, SettingsPanelHeader } from "@marion/ui/components/SettingsPanel";
import { useText } from "@marion/ui/text";
import { createStore, onSettled, Show } from "solid-js";
import { LinuxTaskTeach } from "../task-teach/LinuxTaskTeach";
import { controlForKey, screenPoint } from "./linux-computer-keys";
import { type LinuxComputerPort, linuxComputerPort } from "./linux-computer-port";
import { elementIsShown, registerLinuxComputerViewer } from "./linux-computer-viewers";

const FRAME_INTERVAL_MS = 1000;
const STATE_REFRESH_TICKS = 5;
const STATE_KEYS = {
  absent: "agentSettings.linuxComputer.state.absent",
  stopped: "agentSettings.linuxComputer.state.stopped",
  starting: "agentSettings.linuxComputer.state.starting",
  running: "agentSettings.linuxComputer.state.running",
  error: "agentSettings.linuxComputer.state.error",
} as const;

interface ViewerState {
  view: LinuxComputerAgentView | null;
  frame: LinuxComputerFrame | null;
  control: boolean;
  busy: boolean;
  error: string | null;
}

export function AgentLinuxComputerView(props: {
  agentId: string;
  agentName: string;
  onBack: () => void;
  onClose: () => void;
  port?: LinuxComputerPort | undefined;
}) {
  const { t } = useText();
  return (
    <div class="agent-memories-view">
      <SettingsPanelHeader
        title={t("agentSettings.linuxComputer.title")}
        onBack={props.onBack}
        backLabel={t("agentSettings.backToSettings")}
        onClose={props.onClose}
        closeLabel={t("agentSettings.closeDetails")}
      />
      <SettingsPanelContent>
        <LinuxComputerControls agentId={props.agentId} agentName={props.agentName} port={props.port} />
      </SettingsPanelContent>
    </div>
  );
}

export function LinuxComputerControls(props: {
  agentId: string;
  agentName: string;
  port?: LinuxComputerPort | undefined;
}) {
  const { t, errorMessage } = useText();
  const port = () => props.port ?? linuxComputerPort();
  const initial: ViewerState = { view: null, frame: null, control: false, busy: false, error: null };
  const [state, setState] = createStore(initial);
  let screen: HTMLImageElement | undefined;
  let root: HTMLDivElement | undefined;

  async function run(action: () => Promise<void>): Promise<void> {
    setState((current) => {
      current.busy = true;
    });
    try {
      await action();
      setState((current) => {
        current.error = null;
      });
    } catch (failure) {
      setState((current) => {
        current.error = errorMessage(failure, t("agentSettings.linuxComputer.failed"));
      });
    } finally {
      setState((current) => {
        current.busy = false;
      });
    }
  }

  const showView = (view: LinuxComputerAgentView) =>
    setState((current) => {
      current.view = view;
      if (view.state !== "running") {
        current.frame = null;
        current.control = false;
      }
    });

  onSettled(() => {
    let active = true;
    let timer: number | undefined;
    let tick = 0;
    const agentId = props.agentId;
    const viewer = registerLinuxComputerViewer(agentId, () => elementIsShown(root));
    const poll = async () => {
      if (!active) return;
      tick += 1;
      const polls = viewer.polls();
      if (polls && state.view?.settings.enabled && state.view.state !== "running") {
        if (tick % STATE_REFRESH_TICKS === 0) {
          const view = await port()
            .agent({ agentId })
            .catch(() => null);
          if (active && view) showView(view);
        }
      } else if (polls && state.view?.state === "running") {
        try {
          const frame = await port().frame({ agentId });
          if (!active) return;
          if (frame) {
            setState((current) => {
              current.frame = frame;
            });
          } else showView(await port().agent({ agentId }));
        } catch (failure) {
          if (active)
            setState((current) => {
              current.error = errorMessage(failure, t("agentSettings.linuxComputer.failed"));
            });
        }
      }
      if (active) timer = window.setTimeout(() => void poll(), FRAME_INTERVAL_MS);
    };
    void port()
      .agent({ agentId })
      .then((view) => {
        if (!active) return;
        showView(view);
        void poll();
      })
      .catch((failure: unknown) => {
        if (active)
          setState((current) => {
            current.error = errorMessage(failure, t("agentSettings.linuxComputer.failed"));
          });
      });
    return () => {
      active = false;
      viewer.dispose();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  });

  const setSettings = (input: Omit<SetLinuxComputerSettingsInput, "agentId">) =>
    run(async () => showView(await port().setSettings({ agentId: props.agentId, ...input })));

  const wake = () => run(async () => showView(await port().wake({ agentId: props.agentId })));
  const hibernate = () => run(async () => showView(await port().hibernate({ agentId: props.agentId })));

  function send(control: LinuxComputerControl): void {
    if (!state.control) return;
    port()
      .control({ agentId: props.agentId, control })
      .catch((failure: unknown) =>
        setState((current) => {
          current.error = errorMessage(failure, t("agentSettings.linuxComputer.failed"));
        }),
      );
  }

  function pointAt(event: { clientX: number; clientY: number }) {
    const frame = state.frame;
    if (!frame || !screen) return null;
    return screenPoint(event, screen.getBoundingClientRect(), frame);
  }

  return (
    <div ref={(element) => (root = element)} class="agent-memories-page">
      <Show when={state.view}>
        {(view) => (
          <>
            <ItemGroup class="settings-modal-card">
              <SwitchField
                checked={view().settings.enabled}
                disabled={state.busy}
                onChange={(checked) => void setSettings({ enabled: checked })}
                label={t("agentSettings.linuxComputer.enabled.title")}
                description={t("agentSettings.linuxComputer.enabled.description", { name: props.agentName })}
              />
              <SwitchField
                checked={view().settings.alwaysOn}
                disabled={state.busy || !view().settings.enabled}
                onChange={(checked) => void setSettings({ alwaysOn: checked })}
                label={t("agentSettings.linuxComputer.alwaysOn.title")}
                description={t("agentSettings.linuxComputer.alwaysOn.description")}
              />
              <Show when={view().settings.enabled}>
                <Item class="settings-modal-row">
                  <ItemContent>
                    <ItemTitle>{t(STATE_KEYS[view().state])}</ItemTitle>
                    <Show when={view().error}>{(message) => <ItemDescription>{message()}</ItemDescription>}</Show>
                    <Show when={view().shareFolder}>
                      {(folder) => (
                        <ItemDescription>
                          {t("agentSettings.linuxComputer.shareFolder", { path: folder() })}
                        </ItemDescription>
                      )}
                    </Show>
                  </ItemContent>
                  <ItemActions>
                    <Show
                      when={view().state === "running"}
                      fallback={
                        <Button
                          variant="outline"
                          size="sm"
                          type="button"
                          disabled={state.busy || view().state === "starting"}
                          onClick={() => void wake()}
                        >
                          {t("agentSettings.linuxComputer.wake")}
                        </Button>
                      }
                    >
                      <Button
                        variant="outline"
                        size="sm"
                        type="button"
                        disabled={state.busy}
                        onClick={() => void hibernate()}
                      >
                        {t("agentSettings.linuxComputer.hibernate")}
                      </Button>
                    </Show>
                  </ItemActions>
                </Item>
              </Show>
            </ItemGroup>
            <Show when={view().state === "running" && state.frame}>
              {(frame) => (
                <div class="linux-computer-viewer">
                  <div class="linux-computer-viewer-bar">
                    <span class="linux-computer-viewer-note">
                      {state.control
                        ? t("agentSettings.linuxComputer.controlOn")
                        : t("agentSettings.linuxComputer.controlOff")}
                    </span>
                    <Show when={state.control}>
                      <LinuxTaskTeach agentId={props.agentId} agentName={props.agentName} />
                    </Show>
                    <Button
                      variant={state.control ? "secondary" : "outline"}
                      size="sm"
                      type="button"
                      onClick={() =>
                        setState((current) => {
                          current.control = !current.control;
                        })
                      }
                    >
                      {state.control
                        ? t("agentSettings.linuxComputer.releaseControl")
                        : t("agentSettings.linuxComputer.takeControl")}
                    </Button>
                  </div>
                  <div
                    class="linux-computer-screen"
                    role="application"
                    aria-label={t("agentSettings.linuxComputer.screenLabel", { name: props.agentName })}
                    tabindex="0"
                    data-control={state.control ? "" : undefined}
                    onClick={(event: MouseEvent) => {
                      const point = pointAt(event);
                      if (point) send({ kind: "click", ...point, button: "left", double: false });
                    }}
                    onDblClick={(event: MouseEvent) => {
                      const point = pointAt(event);
                      if (point) send({ kind: "click", ...point, button: "left", double: true });
                    }}
                    onContextMenu={(event: MouseEvent) => {
                      if (!state.control) return;
                      event.preventDefault();
                      const point = pointAt(event);
                      if (point) send({ kind: "click", ...point, button: "right", double: false });
                    }}
                    onWheel={(event: WheelEvent) => {
                      if (!state.control) return;
                      event.preventDefault();
                      const point = pointAt(event);
                      if (point)
                        send({
                          kind: "scroll",
                          ...point,
                          direction: event.deltaY < 0 ? "up" : "down",
                          amount: Math.min(25, Math.max(1, Math.round(Math.abs(event.deltaY) / 40))),
                        });
                    }}
                    onKeyDown={(event: KeyboardEvent) => {
                      if (!state.control) return;
                      const control = controlForKey(event);
                      if (!control) return;
                      event.preventDefault();
                      send(control);
                    }}
                  >
                    <img
                      ref={(element) => (screen = element)}
                      src={frame().imageUrl}
                      alt={t("agentSettings.linuxComputer.screenLabel", { name: props.agentName })}
                      draggable={false}
                    />
                  </div>
                </div>
              )}
            </Show>
          </>
        )}
      </Show>
      <Show when={state.error}>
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
    </div>
  );
}
