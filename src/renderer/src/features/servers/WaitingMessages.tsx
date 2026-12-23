import type { WaitingMessage } from "@marion/contracts/ipc";
import { IconButton, X } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { For } from "solid-js";
import { useServers } from "./servers-context";
import { serversPort } from "./servers-port";
import "./waiting-messages.css";

export function WaitingMessages(props: { messages: readonly WaitingMessage[] }) {
  const { t } = useText();
  const { applyOverview } = useServers();
  const dismiss = (id: string) =>
    void serversPort()
      .computers.dismissMessage(id)
      .then(applyOverview, () => undefined);
  return (
    <For each={props.messages} keyed={({ id }) => id}>
      {(message) => (
        <div class="waiting-message">
          <span class="waiting-message-text">
            {message().problem
              ? t("server.computers.notice.failed", { text: message().text, problem: message().problem ?? "" })
              : t("server.computers.notice.waiting", { text: message().text })}
          </span>
          <IconButton
            size="icon-xs"
            variant="ghost"
            label={t("server.computers.notice.remove")}
            onClick={() => dismiss(message().id)}
          >
            <X aria-hidden="true" />
          </IconButton>
        </div>
      )}
    </For>
  );
}
