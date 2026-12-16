import { DEFAULT_GEMINI_RESERVE, type GeminiReserveSetting, isGeminiReservePercent } from "@marion/contracts/ipc";
import { isDynamicRecord } from "@marion/contracts/runtime-values";
import { Effect, Semaphore } from "effect";
import { PreferenceStore } from "./preference-file";

export type GeminiReservePreferenceStore = PreferenceStore<GeminiReserveSetting>;

export function createGeminiReservePreferenceStore(path: string): GeminiReservePreferenceStore {
  return new PreferenceStore({
    path,
    defaultValue: DEFAULT_GEMINI_RESERVE,
    decode: (parsed) =>
      isDynamicRecord(parsed) && parsed.version === 1 && isGeminiReservePercent(parsed.percent)
        ? { percent: parsed.percent }
        : null,
  });
}

export type GeminiReserveControl = ReturnType<typeof geminiReserveControl>;

export function geminiReserveControl(store: GeminiReservePreferenceStore, changed: () => void) {
  const changes = Semaphore.makeUnsafe(1);
  return {
    get: () => store.get(),
    set: Effect.fn("GeminiReserve.set")(function* (percent: number) {
      return yield* changes.withPermit(
        Effect.gen(function* () {
          const before = store.get().percent;
          const next = yield* store.set({ percent });
          if (before !== percent) changed();
          return next;
        }),
      );
    }),
  };
}
