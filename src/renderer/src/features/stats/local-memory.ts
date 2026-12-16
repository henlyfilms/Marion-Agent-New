import type { LocalMemorySnapshot } from "@marion/contracts/ipc";
import { createSignal, onCleanup } from "solid-js";
import type { LocalMemoryPort } from "./stats-port";

let lastSnapshot: LocalMemorySnapshot | null = null;

export function createLocalMemory(port: () => LocalMemoryPort): () => LocalMemorySnapshot | null {
  const [memory, setMemory] = createSignal<LocalMemorySnapshot | null>(lastSnapshot);
  const keep = (snapshot: LocalMemorySnapshot | null) => {
    lastSnapshot = snapshot;
    setMemory(snapshot);
  };
  let live = true;
  let pushed = false;
  const unsubscribe = port().onMemoryChanged((snapshot) => {
    pushed = true;
    keep(snapshot);
  });
  port()
    .memory()
    .then(
      (snapshot) => {
        if (live && !pushed) keep(snapshot);
      },
      () => undefined,
    );
  onCleanup(() => {
    live = false;
    unsubscribe();
  });
  return memory;
}
