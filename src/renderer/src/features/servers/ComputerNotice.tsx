import { LOCAL_SERVER_ID } from "@marion/contracts/ipc";
import { Button } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createMemo, Show } from "solid-js";
import { useServers } from "./servers-context";
import { serversPort } from "./servers-port";
import { WaitingMessages } from "./WaitingMessages";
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
            <WaitingMessages messages={waiting()} />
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
