import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

const KEPT_MS = 5 * 60_000;

const usedAt = new Map<string, number>();

export const noteOllamaModelUse = (model: string) =>
  Effect.map(Clock.currentTimeMillis, (now) => {
    usedAt.set(model, now);
  });

export const recentOllamaModels = Effect.map(Clock.currentTimeMillis, (now) => {
  for (const [model, at] of usedAt) if (now - at > KEPT_MS) usedAt.delete(model);
  return [...usedAt.keys()];
});
