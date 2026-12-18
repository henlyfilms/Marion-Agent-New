import type { EnvironmentId, UsageProviderKind } from "@marion-code/contracts";
import { collectLimitAccounts, collectLimitPools } from "@marion-code/shared/usageLimits";
import { formatPercent } from "@marion-code/shared/usageFormat";
import { useGT, useLocale } from "gt-react";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { providerClients } from "../settings/providerDriverMeta";
import { ScrollArea } from "../ui/scroll-area";
import { PaceIcon, barColor, useLimitPresentations } from "./UsageLimits";

export function UsageQuotaStrip({
  selectedEnvironmentIds,
  hiddenProviders,
  now,
  onOpen,
}: {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly now: number;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const presentations = useLimitPresentations(selectedEnvironmentIds, hiddenProviders);
  const pills = collectLimitPools(collectLimitAccounts(presentations), now).flatMap((pool) => {
    const binding = pool.windows.reduce<(typeof pool.windows)[number] | null>(
      (lowest, window) =>
        lowest === null || window.remainingPercent < lowest.remainingPercent ? window : lowest,
      null,
    );
    return binding ? [{ pool, window: binding }] : [];
  });
  if (pills.length === 0) return null;
  return (
    <ScrollArea scrollFade hideScrollbars className="-mx-1">
      <div className="flex gap-2 px-1 py-0.5" role="list" aria-label={gt`Subscription limits`}>
        {pills.map(({ pool, window }) => {
          const label = providerClients.get(pool.driver)?.label ?? String(pool.driver);
          const left = formatPercent(window.remainingPercent / 100, undefined, locale);
          return (
            <div role="listitem" key={pool.driver} className="shrink-0">
              <button
                type="button"
                onClick={onOpen}
                aria-label={gt`${{ name: label }}: ${{ percent: left }} left in the ${{ window: window.label }} limit. Open Limits.`}
                className="flex items-center gap-2 rounded-full border border-border/60 bg-card px-3 py-1 text-xs text-foreground outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ProviderInstanceIcon
                  driverKind={pool.driver}
                  displayName={label}
                  className="size-4"
                  iconClassName="size-4 text-foreground/80"
                />
                <span>{label}</span>
                <span className="text-muted-foreground">{window.label}</span>
                <span
                  aria-hidden
                  className="relative h-1.5 w-14 overflow-hidden rounded-full bg-foreground/15"
                >
                  <span
                    className="absolute inset-y-0 left-0 rounded-full"
                    style={{
                      width: `${window.remainingPercent}%`,
                      backgroundColor: barColor(pool.driver),
                    }}
                  />
                  {window.paceRemainingPercent === null ? null : (
                    <span
                      className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-foreground"
                      style={{ left: `${window.paceRemainingPercent}%` }}
                    />
                  )}
                </span>
                <span className="font-semibold tabular-nums">{left}</span>
                {window.pace ? <PaceIcon pace={window.pace} /> : null}
              </button>
            </div>
          );
        })}
      </div>
    </ScrollArea>
  );
}
