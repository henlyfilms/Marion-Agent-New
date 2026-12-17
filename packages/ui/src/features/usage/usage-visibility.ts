import type { AnalyticsModel, AnalyticsProviderDay, HostAnalytics } from "@marion/contracts/ipc";
import {
  OTHER_PROVIDERS_KEY,
  type ProviderVisibilityRow,
  shownProviderKey,
} from "@marion/contracts/provider-visibility";

function sumKnown(left: number | null | undefined, right: number | null | undefined): number | null {
  if (left === null || left === undefined) return right ?? null;
  if (right === null || right === undefined) return left;
  return left + right;
}

function mergeModels(left: AnalyticsModel, right: AnalyticsModel): AnalyticsModel {
  return {
    ...left,
    processedTokens: left.processedTokens + right.processedTokens,
    estimatedCostUsd: sumKnown(left.estimatedCostUsd, right.estimatedCostUsd),
    uncachedInput: sumKnown(left.uncachedInput, right.uncachedInput),
    cachedInput: sumKnown(left.cachedInput, right.cachedInput),
    cacheCreation: sumKnown(left.cacheCreation, right.cacheCreation),
    output: sumKnown(left.output, right.output),
    sessions: left.sessions + right.sessions,
    userMessages: left.userMessages + right.userMessages,
    assistantMessages: left.assistantMessages + right.assistantMessages,
    turns: left.turns + right.turns,
    missingUsageTurns: left.missingUsageTurns + right.missingUsageTurns,
    unpricedRecords: left.unpricedRecords + right.unpricedRecords,
    incompleteRecords: left.incompleteRecords + right.incompleteRecords,
    share: left.share + right.share,
  };
}

function mergeProviderDays(left: AnalyticsProviderDay, right: AnalyticsProviderDay): AnalyticsProviderDay {
  return {
    ...left,
    processedTokens: left.processedTokens + right.processedTokens,
    cachedInput: sumKnown(left.cachedInput, right.cachedInput),
    estimatedCostUsd: sumKnown(left.estimatedCostUsd, right.estimatedCostUsd),
  };
}

function mergeBy<T>(entries: readonly T[], key: (entry: T) => string, merge: (left: T, right: T) => T): T[] {
  const merged = new Map<string, T>();
  for (const entry of entries) {
    const id = key(entry);
    const found = merged.get(id);
    merged.set(id, found ? merge(found, entry) : entry);
  }
  return [...merged.values()];
}

export function usageShownResult(
  result: HostAnalytics,
  rows: readonly ProviderVisibilityRow[] | undefined,
): HostAnalytics {
  const models = result.models.map((model) =>
    shownProviderKey(rows, model.provider) === OTHER_PROVIDERS_KEY
      ? { ...model, provider: OTHER_PROVIDERS_KEY, model: OTHER_PROVIDERS_KEY }
      : model,
  );
  const providerDaily = result.providerDaily.map((day) => ({
    ...day,
    provider: shownProviderKey(rows, day.provider),
  }));
  return {
    ...result,
    models: mergeBy(models, (model) => `${model.provider}\n${model.model}`, mergeModels),
    providerDaily: mergeBy(providerDaily, (day) => `${day.date}\n${day.provider}`, mergeProviderDays),
  };
}
