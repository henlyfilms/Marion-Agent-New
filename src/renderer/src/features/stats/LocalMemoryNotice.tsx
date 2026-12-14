import { LocalMemoryStrip, localMemoryStripShown } from "@marion/ui/features/stats/LocalMemoryStrip";
import { createSignal, Show } from "solid-js";
import { createLocalMemory } from "./local-memory";
import { type LocalMemoryPort, statsPort } from "./stats-port";

export function LocalMemoryNotice(props: { port?: LocalMemoryPort }) {
  const port = () => props.port ?? statsPort().marionStats;
  const memory = createLocalMemory(port);
  const [running, setRunning] = createSignal(false);
  const runAnyway = () => {
    if (running()) return;
    setRunning(true);
    void port()
      .runDespiteMemory()
      .catch(() => undefined)
      .finally(() => setRunning(false));
  };
  return (
    <Show when={localMemoryStripShown(memory()) ? memory() : null}>
      {(snapshot) => <LocalMemoryStrip memory={snapshot()} onRunAnyway={runAnyway} runningAnyway={running()} />}
    </Show>
  );
}
