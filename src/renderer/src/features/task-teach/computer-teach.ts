import {
  TASK_TEACH_IDLE_STATE,
  type TaskTeachDraft,
  type TaskTeachState,
  type TaskTeachSurface,
} from "@marion/contracts/ipc";
import { toast } from "@marion/ui";
import { useText } from "@marion/ui/text";
import { createSignal, onCleanup } from "solid-js";
import { taskTeachPort } from "./task-teach-port";

export function createComputerTeach(surface: Exclude<TaskTeachSurface, "browser">, agentId: () => string) {
  const { t, errorMessage } = useText();
  const port = taskTeachPort();
  const [state, setState] = createSignal<TaskTeachState>(TASK_TEACH_IDLE_STATE);
  const [draft, setDraft] = createSignal<TaskTeachDraft | null>(null);
  const [pending, setPending] = createSignal(false);
  const [available, setAvailable] = createSignal(false);
  onCleanup(port.onChanged(setState));
  void port
    .state()
    .then(setState)
    .catch(() => undefined);
  void port
    .surfaces()
    .then((list) => setAvailable(list.some((entry) => entry.surface === surface && entry.available)))
    .catch(() => undefined);
  const recording = () => {
    const current = state();
    return current.phase !== "idle" && current.surface === surface && current.agentId === agentId() ? current : null;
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
  return {
    state,
    draft,
    pending,
    available,
    recording,
    closeDraft: () => setDraft(null),
    change: (action: "pause" | "resume" | "undo") =>
      void port[action]()
        .then(setState)
        .catch(() => undefined),
    start: () =>
      act(async () => {
        setState(await port.start({ surface, agentId: agentId() }));
      }, "browser.error.teachStart"),
    save: () =>
      act(async () => {
        const stopped = await port.stop({ save: true });
        if (stopped && stopped.steps.length > 0) setDraft(stopped);
        else toast(t("browser.error.teachEmpty"));
      }, "browser.error.teachStop"),
    discard: () =>
      act(async () => {
        await port.stop({ save: false });
      }, "browser.error.teachStop"),
  };
}
