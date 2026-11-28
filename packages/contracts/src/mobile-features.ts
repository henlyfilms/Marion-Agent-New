import { compareReleaseVersions, type ReleaseVersion } from "./release-version";

function versionParts(value: string): ReleaseVersion | null {
  if (!/^\d{1,6}(\.\d{1,6}){0,3}$/u.test(value)) return null;
  return { parts: value.split(".").map(Number), prerelease: [] };
}

export function isNewerMobileVersion(candidate: string, current: string): boolean {
  const next = versionParts(candidate);
  const now = versionParts(current);
  return next !== null && now !== null && compareReleaseVersions(next, now) > 0;
}
