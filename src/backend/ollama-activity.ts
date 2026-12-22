import { namesSameOllamaModel } from "./agent/local-model-load";

const UNLOADED_AFTER_MS = 10 * 60_000;

let active = 0;
const usedModels = new Map<string, number>();

export function beginOllamaUse(): () => void {
  let open = true;
  active += 1;
  return () => {
    if (open) active -= 1;
    open = false;
  };
}

export function ollamaInUse(): boolean {
  return active > 0;
}

export function noteOllamaModel(model: string, now = Date.now()): void {
  usedModels.set(model, now);
}

export function ollamaModelsUsedHere(loaded: readonly string[], now = Date.now()): (model: string) => boolean {
  for (const [model, usedAt] of usedModels) {
    const gone = !loaded.some((name) => namesSameOllamaModel(name, model));
    if (gone && now - usedAt >= UNLOADED_AFTER_MS) usedModels.delete(model);
  }
  return (model) => [...usedModels.keys()].some((used) => namesSameOllamaModel(used, model));
}
