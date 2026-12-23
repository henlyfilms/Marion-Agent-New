import { LOCAL_SERVER_ID } from "@marion/contracts/ipc";
import { Button, IconButton, X } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createMemo, For, Show } from "solid-js";
import { useServers } from "./servers-context";
import { serversPort } from "./servers-port";
import "./computer-notice.css";

export function ComputerNotice() {
  const { t } = useText();
  const { computers, activeServerId, activateServer, applyOverview } = useServers();
  const computer = createMemo(() => computers().computers.find(({ id }) => id === activeServerId()));
  const away = () => {
    const state = computer()?.state;
    return state !== undefined && state !== "online";
  };
  const waiting = () => computer()?.waiting ?? [];
  const dismiss = (id: string) =>
    void serversPort()
      .computers.dismissMessage(id)
      .then(applyOverview, () => undefined);
  return (
    <Show when={away() || waiting().length > 0 ? computer() : undefined}>
      {(shown) => (
        <section class="server-connection-notice computer-notice" role="status" aria-live="polite">
          <div class="computer-notice-text">
            <Show when={away()}>
              <p>
                {t(
                  shown().state === "installing" ? "server.computers.notice.updating" : "server.computers.notice.away",
                  {
                    name: shown().name,
                  },
                )}
              </p>
            </Show>
            <For each={waiting()}>
              {(message) => (
                <div class="computer-notice-message">
                  <span class="computer-notice-preview">
                    {message.problem
                      ? t("server.computers.notice.failed", { text: message.text, problem: message.problem })
                      : t("server.computers.notice.waiting", { text: message.text })}
                  </span>
                  <IconButton
                    size="icon-xs"
                    variant="ghost"
                    label={t("server.computers.notice.remove")}
                    onClick={() => dismiss(message.id)}
                  >
                    <X aria-hidden="true" />
                  </IconButton>
                </div>
              )}
            </For>
          </div>
          <Show when={away()}>
            <div class="server-connection-actions">
              <Button
                variant="outline"
                onClick={() =>
                  void serversPort()
                    .computers.reconnect(shown().id)
                    .then(applyOverview, () => undefined)
                }
              >
                {t("server.computers.retry")}
              </Button>
              <Button variant="ghost" onClick={() => activateServer(LOCAL_SERVER_ID)}>
                {t("server.computers.notice.back")}
              </Button>
            </div>
          </Show>
        </section>
      )}
    </Show>
  );
}
