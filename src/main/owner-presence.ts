export const OWNER_AWAY_SECONDS = 60;

export function ownerAwayAfter(idleSeconds: number): boolean {
  return idleSeconds >= OWNER_AWAY_SECONDS;
}

export function ownerWatches(presence: { focused: boolean; away: boolean }): boolean {
  return presence.focused && !presence.away;
}
