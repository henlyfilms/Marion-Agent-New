import { Lock } from "@marion/ui";
import { useText } from "../../text";

export function PrivateChatBadge(props: { class?: string | undefined }) {
  const { t } = useText();
  return (
    <span class={["private-chat-badge", props.class]} title={t("agent.privateChat.badge")}>
      <Lock aria-hidden="true" />
    </span>
  );
}
