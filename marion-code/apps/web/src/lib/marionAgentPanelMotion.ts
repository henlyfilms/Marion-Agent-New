export const EMBEDDED_PANEL_ANIMATION_DURATION_MS = 225;

const EMBEDDED_PANEL_MOTION_STORAGE_KEY = "marion-code:marion-agent-panel-motion:v1";

export function claimEmbeddedPanelMotionDefault(
  currentDurationMs: number,
  storage: Pick<Storage, "getItem" | "setItem">,
): boolean {
  try {
    if (storage.getItem(EMBEDDED_PANEL_MOTION_STORAGE_KEY) !== null) return false;
    storage.setItem(EMBEDDED_PANEL_MOTION_STORAGE_KEY, "1");
  } catch {
    return false;
  }
  return currentDurationMs === 0;
}
