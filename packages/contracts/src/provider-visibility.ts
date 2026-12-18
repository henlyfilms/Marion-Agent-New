export const HIDDEN_BY_DEFAULT_PROVIDERS = ["opencode"] as const;

export const OTHER_PROVIDERS_KEY = "other";

export interface ProviderVisibilityRow {
  readonly id: string;
  readonly off?: boolean | undefined;
  readonly hidden?: boolean | undefined;
}

export function providerShown(rows: readonly ProviderVisibilityRow[] | undefined, provider: string): boolean {
  const row = rows?.find((candidate) => candidate.id === provider);
  return row === undefined || (row.off !== true && row.hidden !== true);
}

export function shownProviderKey(rows: readonly ProviderVisibilityRow[] | undefined, provider: string): string {
  return providerShown(rows, provider) ? provider : OTHER_PROVIDERS_KEY;
}
