import { AGENT_ROLE_MODES, type AgentRoleMode, isAgentRoleMode } from "@marion/contracts/ipc";
import { For } from "solid-js";
import { RadioGroup } from "../../complex";
import { useText } from "../../text";
import { AGENT_ROLE_LABEL, AgentRoleGlyph } from "./AgentRoleBadge";

export function AgentRoleControl(props: {
  value: AgentRoleMode;
  label: string;
  disabled?: boolean | undefined;
  onChange: (mode: AgentRoleMode) => void;
}) {
  const { t } = useText();
  return (
    <RadioGroup.Root
      class="agent-role-control"
      aria-label={props.label}
      orientation="horizontal"
      value={props.value}
      disabled={props.disabled ?? false}
      onChange={(value) => {
        if (isAgentRoleMode(value) && value !== props.value) props.onChange(value);
      }}
    >
      <For each={AGENT_ROLE_MODES}>
        {(mode) => (
          <RadioGroup.Item class="agent-role-option" value={mode}>
            <RadioGroup.ItemInput />
            <RadioGroup.ItemControl class="agent-role-option-control">
              <span class="agent-role-option-glyphs">
                <AgentRoleGlyph mode={mode} />
              </span>
              <RadioGroup.ItemLabel class="agent-role-option-label">{t(AGENT_ROLE_LABEL[mode])}</RadioGroup.ItemLabel>
            </RadioGroup.ItemControl>
          </RadioGroup.Item>
        )}
      </For>
    </RadioGroup.Root>
  );
}
