import type { TaskTeachParameter, TaskTeachStep } from "@marion/contracts/ipc";
import { taskTeachStepsText } from "@marion/ui/features/task-teach/task-teach-words";
import { useText } from "@marion/ui/text";
import { Show } from "solid-js";
import { TaskTeachRun } from "../task-teach/TaskTeachRun";
import { browserTeachFile } from "./browser-teach-message";
import { useConversationViewScope } from "./conversation-scope";

export function TaskTeachSheetAdapter() {
  const { t } = useText();
  const scope = useConversationViewScope();
  const agents = () => (scope.props.agents ?? []).map((agent) => ({ id: agent.id, name: agent.name }));
  async function sendToChat(steps: readonly TaskTeachStep[], parameters: readonly TaskTeachParameter[]) {
    scope.closeTeachDraft();
    const message = t("browser.teach.message");
    if (await scope.sendCardFile(message, browserTeachFile(t, steps, parameters))) return;
    scope.addPageText(`${message}\n\n${taskTeachStepsText(t, steps, parameters)}`);
  }
  return (
    <Show when={scope.teachDraft()}>
      {(draft) => (
        <TaskTeachRun
          draft={draft()}
          agents={agents()}
          onSendToChat={(steps, parameters) => void sendToChat(steps, parameters)}
          onClose={scope.closeTeachDraft}
        />
      )}
    </Show>
  );
}
