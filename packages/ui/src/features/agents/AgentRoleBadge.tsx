import type { AgentRoleMode } from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Show } from "solid-js";
import { ClipboardList, Hammer } from "../../icons";
import { useText } from "../../text";

export const AGENT_ROLE_LABEL = {
  builder: "agent.role.builder",
  reporter: "agent.role.reporter",
  builder_reporter: "agent.role.builderReporter",
} as const satisfies Record<AgentRoleMode, AppTextKey>;

export function AgentRoleGlyph(props: { mode: AgentRoleMode }) {
  return (
    <>
      <Show when={props.mode !== "reporter"}>
        <Hammer class="agent-role-glyph" aria-hidden="true" />
      </Show>
      <Show when={props.mode !== "builder"}>
        <ClipboardList class="agent-role-glyph" aria-hidden="true" />
      </Show>
    </>
  );
}

export function AgentRoleBadge(props: {
  mode: AgentRoleMode;
  decorative?: boolean | undefined;
  hint?: boolean | undefined;
  class?: string | undefined;
}) {
  const { t } = useText();
  const name = () => t(AGENT_ROLE_LABEL[props.mode]);
  return (
    <Show
      when={props.decorative}
      fallback={
        <span
          class={["agent-role-mark", props.class]}
          data-role={props.mode}
          role="img"
          aria-label={name()}
          title={name()}
        >
          <AgentRoleGlyph mode={props.mode} />
        </span>
      }
    >
      <span
        class={["agent-role-mark", props.class]}
        data-role={props.mode}
        aria-hidden="true"
        title={props.hint ? name() : undefined}
      >
        <AgentRoleGlyph mode={props.mode} />
      </span>
    </Show>
  );
}
