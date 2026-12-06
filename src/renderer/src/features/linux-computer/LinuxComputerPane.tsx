import { useText } from "@marion/ui/text";
import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { LinuxComputerControls } from "./AgentLinuxComputerView";

export function LinuxComputerPane(props: { agentId: string; agentName: string; resizer?: JSX.Element }) {
  const { t } = useText();
  return (
    <aside
      id="linux-computer-panel"
      class="browser-panel side-panel-form-pane"
      aria-label={t("conversation.sidePanel.pane.computer")}
    >
      {props.resizer}
      <div class="side-panel-form-pane-scroll">
        <Show when={props.agentId} keyed>
          {(agentId) => <LinuxComputerControls agentId={agentId} agentName={props.agentName} />}
        </Show>
      </div>
    </aside>
  );
}
