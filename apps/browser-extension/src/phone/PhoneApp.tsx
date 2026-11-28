import { useText } from "@openbot/ui/text";
import { createMemo, createSignal, createStore, Match, onSettled, Show, Switch } from "solid-js";
import { AgentSettingsScreen } from "../AgentSettingsScreen";
import { ChannelScreen } from "../ChannelScreen";
import { ChatScreen } from "../ChatScreen";
import { useStorageArea } from "../extension-storage";
import { HomeScreen } from "../HomeScreen";
import type { HostConnection } from "../host-connection";
import { NewAgentScreen } from "../NewAgentScreen";
import { NewChannelScreen, NewFolderScreen } from "../NewChatItemScreens";
import { createWorkspace, type Workspace } from "../workspace";
import { createGatewayConnection } from "./gateway-connection";
import { PairScreen } from "./PairScreen";
import { PhoneSettingsScreen } from "./PhoneSettingsScreen";
import {
  forgetDevice,
  localStorageArea,
  PersonalApiError,
  type PersonalStatus,
  readStatus,
  readToken,
  saveToken,
} from "./personal-api";
import { PERSONAL_HOST_ID, personalHost } from "./personal-host";
import { VoiceScreen } from "./VoiceScreen";

useStorageArea(localStorageArea);

type Boot =
  | { kind: "checking" }
  | { kind: "pair"; serverName: string }
  | { kind: "ready"; token: string; status: PersonalStatus }
  | { kind: "failed"; message: string };

export function PhoneApp() {
  const { t } = useText();
  const [boot, setBoot] = createSignal<Boot>({ kind: "checking" });

  async function check() {
    setBoot({ kind: "checking" });
    const token = readToken();
    try {
      const status = await readStatus(token);
      if (!status.paired) {
        if (token) saveToken("");
        setBoot({ kind: "pair", serverName: status.serverName });
        return;
      }
      if (!status.ready) {
        setBoot({ kind: "failed", message: t("extension.phone.hostNotReady") });
        return;
      }
      setBoot({ kind: "ready", token, status });
    } catch (error) {
      setBoot({
        kind: "failed",
        message:
          error instanceof PersonalApiError && error.code === "app_not_built"
            ? t("extension.phone.notBuilt")
            : t("extension.phone.unreachable"),
      });
    }
  }
  onSettled(() => {
    void check();
  });
  const pairing = () => {
    const current = boot();
    return current.kind === "pair" ? current : null;
  };
  const failure = () => {
    const current = boot();
    return current.kind === "failed" ? current : null;
  };
  const ready = () => {
    const current = boot();
    return current.kind === "ready" ? current : null;
  };

  return (
    <main class="ext-app pa-app">
      <Switch>
        <Match when={pairing()} keyed>
          {(current) => <PairScreen serverName={current.serverName} onPaired={() => void check()} />}
        </Match>
        <Match when={failure()} keyed>
          {(current) => (
            <div class="ext-state">
              <p>{current.message}</p>
              <button type="button" class="ext-text-button" onClick={() => void check()}>
                {t("common.retry")}
              </button>
            </div>
          )}
        </Match>
        <Match when={ready()} keyed>
          {(current) => (
            <PersonalServerView
              token={current.token}
              status={current.status}
              onForgotten={() => void check()}
              onSessionEnded={() => {
                saveToken("");
                void check();
              }}
            />
          )}
        </Match>
      </Switch>
    </main>
  );
}

interface ViewState {
  status: "connecting" | "ready" | "failed";
  message: string | null;
  offline: boolean;
}

type PushedScreen =
  | { kind: "chat" | "channel" | "new-agent" | "new-channel" | "new-folder" | "settings" }
  | { kind: "agent-settings"; agentId: string };

function PersonalServerView(props: {
  token: string;
  status: PersonalStatus;
  onForgotten: () => void;
  onSessionEnded: () => void;
}) {
  const { t } = useText();
  const host = personalHost(props.status.serverName);
  const [view, setView] = createStore<ViewState>({ status: "connecting", message: null, offline: false });
  const [workspace, setWorkspace] = createSignal<Workspace | null>(null);
  const [pushed, setPushed] = createSignal(false);
  const [screen, setScreen] = createSignal<PushedScreen>({ kind: "chat" });
  const [voiceAgentId, setVoiceAgentId] = createSignal<string | null>(null);
  const voiceAgent = createMemo(() => {
    const agentId = voiceAgentId();
    return agentId ? (workspace()?.state.agents.find((agent) => agent.id === agentId) ?? null) : null;
  });
  let connection: HostConnection | null = null;

  async function open() {
    workspace()?.dispose();
    setWorkspace(null);
    setView((draft) => {
      draft.status = "connecting";
      draft.message = null;
      draft.offline = false;
    });
    try {
      connection ??= createGatewayConnection(props.token, props.status.serverName, {
        event: (event) => workspace()?.handleEvent(event),
        sync: (message) => workspace()?.receiveSync(message),
        state: (update) => {
          workspace()?.connection(update);
          setView((draft) => {
            draft.offline = update.state === "offline";
          });
          if (update.state === "online") void workspace()?.reloadChat();
        },
        sessionEnded: props.onSessionEnded,
      });
      const granted = await connection.connect(host);
      const next = createWorkspace(connection.request, granted, connection.download, connection.transcribe, {
        role: host.role,
        send: connection.sendSync,
      });
      setWorkspace(() => next);
      setView((draft) => {
        draft.status = "ready";
      });
      await next.load();
    } catch (error) {
      setView((draft) => {
        draft.status = "failed";
        draft.message = error instanceof Error ? error.message : t("extension.phone.unreachable");
        draft.offline = false;
      });
    }
  }

  onSettled(() => {
    void open();
    return () => {
      workspace()?.dispose();
      void connection?.dispose();
    };
  });

  function push(kind: Exclude<PushedScreen["kind"], "agent-settings">) {
    setScreen({ kind });
    setPushed(true);
  }
  function openAgent(agentId: string, taskId: string | null = null) {
    workspace()?.openChat(agentId, taskId);
    if (screen().kind !== "chat" || !pushed()) push("chat");
  }
  function openChannel(channelId: string) {
    workspace()?.openChannel(channelId);
    push("channel");
  }
  function startThread(agentId: string, text: string) {
    const current = workspace();
    if (!current) return;
    if (current.threadsAvailable()) current.newThread(agentId);
    else current.openChat(agentId, null);
    push("chat");
    void current.send(text).catch(() => undefined);
  }
  async function forget() {
    await forgetDevice(props.token).catch(() => undefined);
    saveToken("");
    props.onForgotten();
  }
  const back = () => setPushed(false);

  return (
    <Switch>
      <Match when={view.status === "failed"}>
        <div class="ext-state">
          <p>{view.message}</p>
          <button type="button" class="ext-text-button" onClick={() => void open()}>
            {t("common.retry")}
          </button>
        </div>
      </Match>
      <Match when={workspace()}>
        {(current) => (
          <>
            <div class="ext-stack" data-pushed={pushed() ? "" : undefined}>
              <section class="ext-layer ext-home" inert={pushed()}>
                <HomeScreen
                  workspace={current()}
                  serverName={props.status.serverName}
                  hosts={[host]}
                  hostId={PERSONAL_HOST_ID}
                  offline={view.offline}
                  onOpenAgent={(agentId) => openAgent(agentId)}
                  onOpenChannel={openChannel}
                  onCreate={(kind) =>
                    push(kind === "agent" ? "new-agent" : kind === "channel" ? "new-channel" : "new-folder")
                  }
                  onStartThread={startThread}
                  onSelectHost={() => undefined}
                  onSignOut={() => void forget()}
                  onOpenSettings={() => push("settings")}
                  sharing={false}
                  canShare={false}
                  outbox={false}
                />
              </section>
              <section class="ext-layer ext-chat-layer" inert={!pushed()}>
                <Show when={screen()} keyed>
                  {(shown) => (
                    <Switch>
                      <Match when={shown.kind === "new-agent"}>
                        <NewAgentScreen
                          workspace={current()}
                          onClose={back}
                          onCreated={(agentId) => openAgent(agentId)}
                        />
                      </Match>
                      <Match when={shown.kind === "new-channel"}>
                        <NewChannelScreen workspace={current()} onClose={back} onCreated={openChannel} />
                      </Match>
                      <Match when={shown.kind === "new-folder"}>
                        <NewFolderScreen workspace={current()} onClose={back} onCreated={back} />
                      </Match>
                      <Match when={shown.kind === "settings"}>
                        <PhoneSettingsScreen
                          serverName={props.status.serverName}
                          deviceName={props.status.deviceName}
                          onBack={back}
                          onForget={() => void forget()}
                        />
                      </Match>
                      <Match when={shown.kind === "agent-settings" ? shown.agentId : undefined}>
                        {(agentId) => (
                          <AgentSettingsScreen
                            workspace={current()}
                            settings={current().settings}
                            agentId={agentId()}
                            onClose={() => push("chat")}
                          />
                        )}
                      </Match>
                      <Match when={shown.kind === "channel"}>
                        <ChannelScreen
                          workspace={current()}
                          onBack={back}
                          onOpenAgent={(agentId) => openAgent(agentId)}
                        />
                      </Match>
                      <Match when={current().state.chat}>
                        <ChatScreen
                          workspace={current()}
                          onBack={back}
                          onOpenSettings={(agentId) => setScreen({ kind: "agent-settings", agentId })}
                          onOpen={(agentId, taskId) => openAgent(agentId, taskId)}
                          onVoice={setVoiceAgentId}
                        />
                      </Match>
                    </Switch>
                  )}
                </Show>
              </section>
            </div>
            <Show when={voiceAgentId()} keyed>
              {(agentId) => (
                <Show when={voiceAgent()}>
                  {(agent) => (
                    <VoiceScreen
                      workspace={current()}
                      agent={agent()}
                      onClose={() => {
                        if (voiceAgentId() === agentId) setVoiceAgentId(null);
                      }}
                    />
                  )}
                </Show>
              )}
            </Show>
          </>
        )}
      </Match>
      <Match when={true}>
        <div class="ext-state">
          <p>{t("extension.connection.connecting", { server: props.status.serverName })}</p>
        </div>
      </Match>
    </Switch>
  );
}
