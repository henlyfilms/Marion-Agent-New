import { LocalMemoryStrip, localMemoryStripShown } from "@marion/ui/features/stats/LocalMemoryStrip";
import { Show } from "solid-js";
import { createLocalMemory } from "./local-memory";
import { type LocalMemoryPort, statsPort } from "./stats-port";

export function LocalMemoryNotice(props: { port?: LocalMemoryPort }) {
  const memory = createLocalMemory(() => props.port ?? statsPort().marionStats);
  return (
    <Show when={localMemoryStripShown(memory()) ? memory() : null}>
      {(snapshot) => <LocalMemoryStrip memory={snapshot()} />}
    </Show>
  );
}
