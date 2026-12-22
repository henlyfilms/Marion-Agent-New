const KEPT_MS = 5 * 60_000;

const usedAt = new Map<string, number>();

export function noteOllamaModelUse(model: string, now = Date.now()): void {
  usedAt.set(model, now);
}

export function recentOllamaModels(now = Date.now()): ReadonlyArray<string> {
  for (const [model, at] of usedAt) if (now - at > KEPT_MS) usedAt.delete(model);
  return [...usedAt.keys()];
}
