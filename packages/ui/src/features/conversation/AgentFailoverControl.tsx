import {
  AGENT_FAILOVER_POLICIES,
  type AgentBackupModels,
  type AgentFailoverPolicy,
  isAgentFailoverPolicy,
} from "@marion/contracts/ipc";
import type { AppTextKey } from "@marion/i18n";
import { Text } from "@marion/ui";
import { For, Show } from "solid-js";
import { RadioGroup } from "../../complex";
import { useText } from "../../text";

const POLICY_LABEL = {
  inherit: "agentSettings.failover.inherit",
  hold: "agentSettings.failover.hold",
  backup: "agentSettings.failover.backup",
} as const satisfies Record<AgentFailoverPolicy, AppTextKey>;

const POLICY_DESCRIPTION = {
  inherit: "agentSettings.failover.inheritDescription",
  hold: "agentSettings.failover.holdDescription",
  backup: "agentSettings.failover.backupDescription",
} as const satisfies Record<AgentFailoverPolicy, AppTextKey>;

export interface AgentFailoverControlProps {
  value: AgentFailoverPolicy;
  backupModels: AgentBackupModels | null;
  disabled?: boolean | undefined;
  onChange: (next: AgentFailoverPolicy) => void;
}

export function AgentFailoverControl(props: AgentFailoverControlProps) {
  const { t } = useText();
  const manualBackups = () => props.value !== "hold" && props.backupModels !== null && !props.backupModels.automatic;
  return (
    <div class="agent-compaction-control">
      <RadioGroup.Root
        class="agent-role-control"
        aria-label={t("agentSettings.failover.label")}
        orientation="horizontal"
        value={props.value}
        disabled={props.disabled}
        onChange={(value) => {
          if (isAgentFailoverPolicy(value) && value !== props.value) props.onChange(value);
        }}
      >
        <For each={AGENT_FAILOVER_POLICIES}>
          {(item) => (
            <RadioGroup.Item class="agent-role-option" value={item}>
              <RadioGroup.ItemInput />
              <RadioGroup.ItemControl class="agent-role-option-control">
                <RadioGroup.ItemLabel class="agent-role-option-label">{t(POLICY_LABEL[item])}</RadioGroup.ItemLabel>
              </RadioGroup.ItemControl>
            </RadioGroup.Item>
          )}
        </For>
      </RadioGroup.Root>
      <div class="settings-link-note agent-role-note">
        <Text as="p" variant="caption" tone="secondary">
          {t(POLICY_DESCRIPTION[props.value])}
        </Text>
        <Show when={manualBackups()}>
          <Text as="p" variant="caption" tone="secondary">
            {t("agentSettings.failover.manualNote")}
          </Text>
        </Show>
        <Text as="p" variant="caption" tone="secondary">
          {t("agentSettings.failover.returns")}
        </Text>
      </div>
    </div>
  );
}
