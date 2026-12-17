import {
  type AgentProviderId,
  DEFAULT_PROVIDER_ACCOUNT_ID,
  type ProviderUsageResetOutcome,
  type ProviderUsageResets,
} from "@marion/contracts/ipc";
import type { AccountUsageProviderRow } from "@marion/ui/features/account/account-usage-view";
import type { UsageLimitsActions } from "@marion/ui/features/usage/UsageLimitsPooled";
import { createEffect, createSignal, untrack } from "solid-js";
import { useProviders } from "../../providers";

export function useUsageLimitActions(
  rows: () => readonly AccountUsageProviderRow[],
  afterReset: () => void,
): () => UsageLimitsActions | null {
  const { providerAccounts } = useProviders();
  const [resets, setResets] = createSignal<readonly ProviderUsageResets[]>([]);
  const read = (providers: readonly AgentProviderId[]) => {
    const actions = providerAccounts();
    if (!actions?.usageResets || providers.length === 0) {
      setResets([]);
      return;
    }
    const usageResets = actions.usageResets;
    void Promise.all(providers.map((provider) => usageResets(provider).catch(() => [])))
      .then((readings) => setResets(readings.flat()))
      .catch(() => setResets([]));
  };
  const limitProviders = () =>
    [
      ...new Set(
        rows()
          .filter((row) => row.reportsUsage)
          .map((row) => row.provider),
      ),
    ].sort();
  createEffect(
    () => limitProviders().join(","),
    () => read(untrack(limitProviders)),
  );
  return () => {
    const actions = providerAccounts();
    const resetUsage = actions?.resetUsage;
    if (!resetUsage) return null;
    return {
      credits: (provider, accountId) =>
        resets().find(
          (reading) =>
            reading.provider === provider && reading.accountId === (accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID),
        )?.available ?? 0,
      reset: async (provider, accountId): Promise<ProviderUsageResetOutcome> => {
        const outcome = await resetUsage(provider, accountId ?? DEFAULT_PROVIDER_ACCOUNT_ID);
        read(untrack(limitProviders));
        afterReset();
        return outcome;
      },
    };
  };
}
