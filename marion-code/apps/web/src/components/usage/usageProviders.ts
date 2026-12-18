import type { ServerProvider, UsageBucket, UsageProviderKind } from "@marion-code/contracts";

import { PROVIDER_DISPLAY_NAMES, ProviderDriverKind } from "@marion-code/contracts";

import type { UsageMetric } from "./usageShortcuts";

type UsageProviderPresentation = {
  readonly label: string;
  readonly color: string;
  readonly driverKind: ProviderDriverKind;
};

export const PROVIDER_PRESENTATION = {
  codex: {
    label: "Codex",
    color: "var(--usage-series-codex)",
    driverKind: ProviderDriverKind.make("codex"),
  },
  claude: {
    label: "Claude Code",
    color: "var(--usage-series-claude)",
    driverKind: ProviderDriverKind.make("claudeAgent"),
  },
  grok: {
    label: PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make("grok")] ?? "Grok",
    color: "var(--usage-series-grok)",
    driverKind: ProviderDriverKind.make("grok"),
  },
  opencode: {
    label: "OpenCode",
    color: "var(--usage-series-opencode)",
    driverKind: ProviderDriverKind.make("opencode"),
  },
  antigravity: {
    label: "Antigravity",
    color: "var(--usage-series-antigravity)",
    driverKind: ProviderDriverKind.make("antigravity"),
  },
  pi: {
    label: "Pi",
    color: "var(--usage-series-pi)",
    driverKind: ProviderDriverKind.make("pi"),
  },
  muse: {
    label: "Muse Code",
    color: "var(--usage-series-muse)",
    driverKind: ProviderDriverKind.make("muse"),
  },
} satisfies Record<UsageProviderKind, UsageProviderPresentation>;

export const PROVIDER_ORDER = Object.keys(PROVIDER_PRESENTATION) as UsageProviderKind[];

export function providersWithUsage(
  totals: readonly {
    readonly provider: UsageProviderKind;
    readonly costUsd: number;
    readonly totalTokens: number;
  }[],
): readonly UsageProviderKind[] {
  const active = new Set(
    totals
      .filter((entry) => entry.totalTokens > 0 || entry.costUsd > 0)
      .map((entry) => entry.provider),
  );
  return PROVIDER_ORDER.filter((provider) => active.has(provider));
}

export function enabledProviderDrivers(
  providers: readonly Pick<ServerProvider, "driver" | "enabled">[],
): ReadonlySet<ProviderDriverKind> {
  return new Set(
    providers.filter((provider) => provider.enabled).map((provider) => provider.driver),
  );
}

const bucketTokens = (bucket: Pick<UsageBucket, "totals">) =>
  bucket.totals.uncachedInputTokens +
  bucket.totals.cachedInputTokens +
  bucket.totals.cacheCreationTokens +
  bucket.totals.outputTokens;

export function offeredUsageProviders(
  enabledDrivers: ReadonlySet<ProviderDriverKind>,
  buckets: readonly Pick<UsageBucket, "provider" | "totals" | "costUsd">[],
): readonly UsageProviderKind[] {
  const used = new Set(
    buckets
      .filter((bucket) => bucketTokens(bucket) > 0 || bucket.costUsd > 0)
      .map((bucket) => bucket.provider),
  );
  return PROVIDER_ORDER.filter(
    (provider) =>
      enabledDrivers.has(PROVIDER_PRESENTATION[provider].driverKind) || used.has(provider),
  );
}

export function rankProvidersByMetric(
  providers: readonly UsageProviderKind[],
  totals: readonly {
    readonly provider: UsageProviderKind;
    readonly costUsd: number;
    readonly totalTokens: number;
  }[],
  metric: UsageMetric,
): readonly UsageProviderKind[] {
  const field = metric === "cost" ? "costUsd" : "totalTokens";
  const value = (provider: UsageProviderKind) =>
    totals.find((entry) => entry.provider === provider)?.[field] ?? 0;
  return providers.toSorted((left, right) => value(right) - value(left));
}
