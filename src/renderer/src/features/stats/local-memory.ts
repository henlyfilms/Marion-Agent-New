import type { LocalMemorySnapshot } from "@marion/contracts/ipc";
import { createSignal, onCleanup } from "solid-js";
import type { LocalMemoryPort } from "./stats-port";

export function createLocalMemory(port: () => LocalMemoryPort): () => LocalMemorySnapshot | null {
  const [memory, setMemory] = createSignal<LocalMemorySnapshot | null>(null);
  let live = true;
  let pushed = false;
  const unsubscribe = port().onMemoryChanged((snapshot) => {
    pushed = true;
    setMemory(snapshot);
  });
  port()
    .memory()
    .then(
      (snapshot) => {
        if (live && !pushed) setMemory(snapshot);
      },
      () => undefined,
    );
  onCleanup(() => {
    live = false;
    unsubscribe();
  });
  return memory;
}
