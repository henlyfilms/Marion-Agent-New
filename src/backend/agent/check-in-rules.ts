const CHECK_IN_OWNER_QUIET_MS = 20 * 60_000;
export const CHECK_IN_DAILY_LIMIT = 6;
const DAY_MS = 24 * 60 * 60_000;

export type CheckInSkip = "owner-active" | "daily-limit";

export function isCheckInRoutine(name: string): boolean {
  return /^\s*check[\s-]?ins?\b/iu.test(name);
}

export function checkInSkip(input: {
  readonly routineName: string;
  readonly now: Date;
  readonly ownerMessageAt: number | null;
  readonly runTimes: readonly string[];
}): CheckInSkip | null {
  if (!isCheckInRoutine(input.routineName)) return null;
  const now = input.now.getTime();
  if (input.ownerMessageAt !== null && now - input.ownerMessageAt < CHECK_IN_OWNER_QUIET_MS) return "owner-active";
  const recent = input.runTimes.filter((time) => {
    const at = Date.parse(time);
    return Number.isFinite(at) && at <= now && now - at < DAY_MS;
  });
  return recent.length >= CHECK_IN_DAILY_LIMIT ? "daily-limit" : null;
}
