import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  type ProviderUsageResetOutcome,
  type ProviderUsageResets,
} from "@marion/contracts/ipc";
import type { AccountUsageProviderRow } from "@marion/ui/features/account/account-usage-view";
import type { UsageLimitsActions } from "@marion/ui/features/usage/UsageLimitsPooled";
import { createEffect, createMemo, createSignal } from "solid-js";
import { useProviders } from "../../providers";

export function useUsageLimitActions(
  rows: () => readonly AccountUsageProviderRow[],
  afterReset: () => void,
): () => UsageLimitsActions | null {
  const { providerAccounts } = useProviders();
  const [resets, setResets] = createSignal<readonly ProviderUsageResets[]>([]);
  const [revision, setRevision] = createSignal(0);
  const limitProviders = createMemo(
    () =>
      [
        ...new Set(
          rows()
            .filter((row) => row.reportsUsage)
            .map((row) => row.provider),
        ),
      ].sort(),
    { equals: (left, right) => left.length === right.length && left.every((provider, i) => provider === right[i]) },
  );
  createEffect(
    () => ({ providers: limitProviders(), usageResets: providerAccounts()?.usageResets, revision: revision() }),
    ({ providers, usageResets }) => {
      if (!usageResets || !providers.length) {
        setResets([]);
        return;
      }
      let active = true;
      void Promise.all(providers.map((provider) => usageResets(provider).catch(() => []))).then((readings) => {
        if (active) setResets(readings.flat());
      });
      return () => {
        active = false;
      };
    },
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
        setRevision((current) => current + 1);
        afterReset();
        return outcome;
      },
    };
  };
}
