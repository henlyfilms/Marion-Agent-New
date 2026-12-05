export const DICTATION_SCROLL_STICKY_THRESHOLD_PX = 24;
const DICTATION_ALIGN_TAIL_WORDS = 3;
const DICTATION_ALIGN_SHIFTS = [0, -1, 1, -2, 2] as const;

export interface DictationScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export function isDictationScrollNearBottom(
  metrics: DictationScrollMetrics,
  threshold = DICTATION_SCROLL_STICKY_THRESHOLD_PX,
): boolean {
  const distanceFromBottom = metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;
  return distanceFromBottom <= threshold;
}

export function isDictationEditKey(event: {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  isComposing?: boolean;
}): boolean {
  if (event.isComposing) return false;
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
    return lower === "x" || lower === "v" || lower === "a";
  }
  if (event.altKey) return false;
  return key.length === 1;
}

export function spokenWords(text: string): string[] {
  return text.trim().split(/\s+/u).filter(Boolean);
}

function spokenWordKey(word: string): string {
  return word.toLocaleLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

export function dictationRemainder(live: string, committed: string): string {
  const liveWords = spokenWords(live);
  const committedWords = spokenWords(committed);
  if (committedWords.length === 0) return liveWords.join(" ");
  const liveKeys = liveWords.map(spokenWordKey);
  const tail = committedWords.slice(-DICTATION_ALIGN_TAIL_WORDS).map(spokenWordKey).join("");
  for (const shift of DICTATION_ALIGN_SHIFTS) {
    const end = committedWords.length + shift;
    if (end < 1 || end > liveWords.length) continue;
    for (let span = 1; span <= Math.min(end, DICTATION_ALIGN_TAIL_WORDS + 1); span += 1)
      if (liveKeys.slice(end - span, end).join("") === tail) return liveWords.slice(end).join(" ");
  }
  return liveWords.slice(committedWords.length).join(" ");
}

export function joinDictation(text: string, addition: string): string {
  const spoken = addition.trim();
  if (!spoken) return text;
  if (!text || /\s$/u.test(text)) return `${text}${spoken}`;
  return `${text} ${spoken}`;
}
