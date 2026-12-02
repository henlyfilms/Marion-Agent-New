import { VOICE_MODELS, type VoiceModelStatus } from "@marion/contracts/ipc";
import { describe, expect, it } from "vitest";
import { selectableDictationModels } from "./dictation-model-picker";

describe("selectableDictationModels", () => {
  it("includes non-retired local models and cloud models by default", () => {
    const models = selectableDictationModels("parakeet-tdt-0.6b-v3", []);
    const ids = new Set(models.map((model) => model.id));
    for (const model of VOICE_MODELS) {
      if (model.kind === "cloud" || !model.retired) {
        expect(ids.has(model.id)).toBe(true);
      } else {
        expect(ids.has(model.id)).toBe(false);
      }
    }
  });

  it("retains a retired local model when it is selected or already downloaded", () => {
    const retiredLocal = VOICE_MODELS.find((model) => model.kind === "local" && model.retired);
    if (!retiredLocal) return;

    const whenSelected = selectableDictationModels(retiredLocal.id, []);
    expect(whenSelected.some((model) => model.id === retiredLocal.id)).toBe(true);

    const readyStatus: VoiceModelStatus = {
      modelId: retiredLocal.id,
      phase: "ready",
      progress: 100,
      message: null,
    };
    const whenReady = selectableDictationModels("parakeet-tdt-0.6b-v3", [readyStatus]);
    expect(whenReady.some((model) => model.id === retiredLocal.id)).toBe(true);
  });
});
