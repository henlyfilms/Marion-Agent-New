export const DICTATION_SCROLL_STICKY_THRESHOLD_PX = 24;

export interface DictationScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/**
 * Returns true when the dictation viewport is within `threshold` pixels of the bottom.
 * When false, the user has scrolled up to read or edit earlier text and incoming
 * transcript chunks must NOT snap the viewport back to the bottom.
 */
export function isDictationScrollNearBottom(
  metrics: DictationScrollMetrics,
  threshold = DICTATION_SCROLL_STICKY_THRESHOLD_PX,
): boolean {
  const distanceFromBottom = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;
  return distanceFromBottom <= threshold;
}

/**
 * Computes whether a keydown event represents an intentional edit or navigation
 * action that should expose the live contentEditable editor during dictation.
 */
export function isDictationEditKey(event: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
}): boolean {
  const key = event.key;
  if (
    key === "Backspace" ||
    key === "Delete" ||
    key === "ArrowLeft" ||
    key === "ArrowRight" ||
    key === "ArrowUp" ||
    key === "ArrowDown" ||
    key === "Home" ||
    key === "End"
  ) {
    return true;
  }
  if (event.metaKey || event.ctrlKey) {
    const lower = key.toLowerCase();
    return lower === "x" || lower === "v" || lower === "z" || lower === "a";
  }
  if (event.altKey) return false;
  return key.length === 1;
}

/**
 * Returns true when the read-only animated dictation overlay should cover the editor.
 * Once the user starts editing/deleting mid-dictation, we switch to live-editable
 * mode so their caret, selection, and deletions are never clobbered by live chunks.
 */
export function shouldShowDictationOverlay(input: { dictating: boolean; editingDuringDictation: boolean }): boolean {
  return input.dictating && !input.editingDuringDictation;
}
