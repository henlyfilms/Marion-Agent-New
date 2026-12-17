import { TASK_TEACH_IDLE_STATE, type TaskTeachDraft, type TaskTeachState } from "@marion/contracts/ipc";
import { Button, toast } from "@marion/ui";
import { BrowserTeachBar } from "@marion/ui/features/browser/BrowserTeachBar";
import { useText } from "@marion/ui/text";
import { createSignal, onCleanup, Show } from "solid-js";
import { TaskTeachRun } from "./TaskTeachRun";
import { taskTeachPort } from "./task-teach-port";

export function LinuxTaskTeach(props: { agentId: string; agentName: string }) {
  const { t, errorMessage } = useText();
  const port = taskTeachPort();
  const [state, setState] = createSignal<TaskTeachState>(TASK_TEACH_IDLE_STATE);
  const [draft, setDraft] = createSignal<TaskTeachDraft | null>(null);
  const [pending, setPending] = createSignal(false);
  onCleanup(port.onChanged(setState));
  void port
    .state()
    .then(setState)
    .catch(() => undefined);
  const mine = () => {
    const current = state();
    return current.phase !== "idle" && current.surface === "linux" && current.agentId === props.agentId
      ? current
      : null;
  };
  async function act(work: () => Promise<void>, fallback: "browser.error.teachStart" | "browser.error.teachStop") {
    if (pending()) return;
    setPending(true);
    try {
      await work();
    } catch (error) {
      toast(errorMessage(error, t(fallback)));
    } finally {
      setPending(false);
    }
  }
  const change = (action: "pause" | "resume" | "undo") =>
    void port[action]()
      .then(setState)
      .catch(() => undefined);

  return (
    <>
      <Show
        when={mine()}
        fallback={
          <Button
            variant="outline"
            size="sm"
            type="button"
            disabled={pending() || state().phase !== "idle"}
            onClick={() =>
              void act(async () => {
                setState(await port.start({ surface: "linux", agentId: props.agentId }));
              }, "browser.error.teachStart")
            }
          >
            {t("composer.command.teach.title")}
          </Button>
        }
      >
        {(recording) => (
          <BrowserTeachBar
            agentName={props.agentName}
            startedAt={recording().startedAt}
            pending={pending()}
            steps={recording().steps.length}
            gaps={recording().steps.filter((step) => step.kind === "gap").length}
            paused={recording().phase === "paused"}
            pausedMs={recording().pausedMs}
            limit={recording().limit}
            onPause={() => change("pause")}
            onResume={() => change("resume")}
            onUndo={() => change("undo")}
            onStart={() => undefined}
            onSave={() =>
              void act(async () => {
                const stopped = await port.stop({ save: true });
                if (stopped && stopped.steps.length > 0) setDraft(stopped);
                else toast(t("browser.error.teachEmpty"));
              }, "browser.error.teachStop")
            }
            onClose={() =>
              void act(async () => {
                await port.stop({ save: false });
              }, "browser.error.teachStop")
            }
          />
        )}
      </Show>
      <Show when={draft()}>
        {(shown) => (
          <TaskTeachRun
            draft={shown()}
            agents={[{ id: props.agentId, name: props.agentName }]}
            onClose={() => setDraft(null)}
          />
        )}
      </Show>
    </>
  );
}
