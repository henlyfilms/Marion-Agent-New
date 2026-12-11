const LEGACY_ENVIRONMENT_PREFIXES = ["T3CODE_", "T3_CODE_", "T3_"] as const;
const ENVIRONMENT_PREFIX = "MARION_CODE_";

export function marionCodeNameOfLegacyVariable(name: string): string | undefined {
  const prefix = LEGACY_ENVIRONMENT_PREFIXES.find((candidate) => name.startsWith(candidate));
  return prefix === undefined || name.length === prefix.length
    ? undefined
    : `${ENVIRONMENT_PREFIX}${name.slice(prefix.length)}`;
}

export function adoptLegacyEnvironment(environment: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(environment)) {
    const renamed = marionCodeNameOfLegacyVariable(name);
    if (renamed === undefined || value === undefined || environment[renamed] !== undefined) {
      continue;
    }
    environment[renamed] = value;
  }
}
