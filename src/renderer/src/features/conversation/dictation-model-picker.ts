import { VOICE_MODELS, type VoiceModelId, type VoiceModelInfo, type VoiceModelStatus } from "@marion/contracts/ipc";

export function selectableDictationModels(
  selectedModelId: VoiceModelId | null | undefined,
  statuses: readonly VoiceModelStatus[] = [],
  models: readonly VoiceModelInfo[] = VOICE_MODELS,
): VoiceModelInfo[] {
  const statusById = new Map<VoiceModelId, VoiceModelStatus>(statuses.map((status) => [status.modelId, status]));
  return models.filter(
    (model) =>
      model.kind === "cloud" ||
      !model.retired ||
      selectedModelId === model.id ||
      (statusById.get(model.id)?.phase ?? "missing") !== "missing",
  );
}
