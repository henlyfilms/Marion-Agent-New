import { Button } from "@marion/ui";
import { BrowserTeachBar } from "@marion/ui/features/browser/BrowserTeachBar";
import { useText } from "@marion/ui/text";
import { Show } from "solid-js";
import { createComputerTeach } from "./computer-teach";
import { TaskTeachRun } from "./TaskTeachRun";

export function LinuxTaskTeach(props: { agentId: string; agentName: string }) {
  const { t } = useText();
  const teach = createComputerTeach("linux", () => props.agentId);

  return (
    <>
      <Show
        when={teach.recording()}
        fallback={
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={teach.pending() || teach.state().phase !== "idle"}
            onClick={() => void teach.start()}
          >
            {t("composer.command.teach.title")}
          </Button>
        }
      >
        {(recording) => (
          <BrowserTeachBar
            agentName={props.agentName}
            startedAt={recording().startedAt}
            pending={teach.pending()}
            steps={recording().steps.length}
            gaps={recording().steps.filter((step) => step.kind === "gap").length}
            paused={recording().phase === "paused"}
            pausedMs={recording().pausedMs}
            limit={recording().limit}
            onPause={() => teach.change("pause")}
            onResume={() => teach.change("resume")}
            onUndo={() => teach.change("undo")}
            onStart={() => undefined}
            onSave={() => void teach.save()}
            onClose={() => void teach.discard()}
          />
        )}
      </Show>
      <Show when={teach.draft()}>
        {(shown) => (
          <TaskTeachRun
            draft={shown()}
            agents={[{ id: props.agentId, name: props.agentName }]}
            onClose={teach.closeDraft}
          />
        )}
      </Show>
    </>
  );
}
