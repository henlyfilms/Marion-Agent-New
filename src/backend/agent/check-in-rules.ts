const CHECK_IN_OWNER_QUIET_MS = 20 * 60_000;

export type CheckInSkip = "owner-active";

export function isCheckInRoutine(name: string): boolean {
  return /^\s*check[\s-]?ins?\b/iu.test(name);
}

export function checkInSkip(input: {
  readonly routineName: string;
  readonly now: Date;
  readonly ownerMessageAt: number | null;
}): CheckInSkip | null {
  if (!isCheckInRoutine(input.routineName)) return null;
  const now = input.now.getTime();
  if (input.ownerMessageAt !== null && now - input.ownerMessageAt < CHECK_IN_OWNER_QUIET_MS) return "owner-active";
  return null;
}
