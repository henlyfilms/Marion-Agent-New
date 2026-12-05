import { joinDictation } from "@marion/ui/features/conversation/dictation-editing";

export type DictationEndKind = "cancel" | "stop";

export interface DictationRecovery {
  kind: DictationEndKind;
  draftKey: string;
  draftBefore: string;
  draftAfter: string;
  transcript: string;
}

export interface DictationHistory {
  undo: DictationRecovery | null;
  redo: DictationRecovery | null;
  paused: DictationRecovery | null;
}

export type DictationHistories = Readonly<Record<string, DictationHistory>>;

export type DictationNotice = "undoCancel" | "undoStop" | "redoCancel" | "redoStop";

export interface DictationHistoryChange {
  histories: DictationHistories;
  draftText: string;
  notice: DictationNotice;
}

const EMPTY_HISTORY: DictationHistory = { undo: null, redo: null, paused: null };

function historyFor(histories: DictationHistories, draftKey: string): DictationHistory {
  return histories[draftKey] ?? EMPTY_HISTORY;
}

function withHistory(histories: DictationHistories, draftKey: string, next: DictationHistory): DictationHistories {
  const copy = { ...histories };
  if (!next.undo && !next.redo && !next.paused) delete copy[draftKey];
  else copy[draftKey] = next;
  return copy;
}

export function recordDictationEnd(histories: DictationHistories, recovery: DictationRecovery): DictationHistories {
  return withHistory(histories, recovery.draftKey, { undo: recovery, redo: null, paused: null });
}

export function canUndoDictation(histories: DictationHistories, draftKey: string): boolean {
  return historyFor(histories, draftKey).undo !== null;
}

export function canRedoDictation(histories: DictationHistories, draftKey: string): boolean {
  return historyFor(histories, draftKey).redo !== null;
}

export function pausedDictation(histories: DictationHistories, draftKey: string): DictationRecovery | null {
  return historyFor(histories, draftKey).paused;
}

export function undoDictationEnd(
  histories: DictationHistories,
  draftKey: string,
  currentDraft: string,
): DictationHistoryChange | null {
  const entry = historyFor(histories, draftKey).undo;
  if (!entry) return null;
  if (currentDraft !== entry.draftAfter) return null;
  return {
    histories: withHistory(histories, draftKey, { undo: null, redo: entry, paused: entry }),
    draftText: entry.draftBefore,
    notice: entry.kind === "cancel" ? "undoCancel" : "undoStop",
  };
}

export function redoDictationEnd(
  histories: DictationHistories,
  draftKey: string,
  currentDraft: string,
): DictationHistoryChange | null {
  const history = historyFor(histories, draftKey);
  const entry = history.redo;
  if (!entry || history.paused !== entry || currentDraft !== entry.draftBefore) return null;
  return {
    histories: withHistory(histories, draftKey, { undo: entry, redo: null, paused: null }),
    draftText: entry.draftAfter,
    notice: entry.kind === "cancel" ? "redoCancel" : "redoStop",
  };
}

export function noteManualDictationEdit(histories: DictationHistories, draftKey: string): DictationHistories {
  const history = historyFor(histories, draftKey);
  if (!history.undo && !history.redo) return histories;
  return withHistory(histories, draftKey, { undo: null, redo: null, paused: history.paused });
}

export function settlePausedDictation(histories: DictationHistories, draftKey: string): DictationHistories {
  if (histories[draftKey] === undefined) return histories;
  return withHistory(histories, draftKey, EMPTY_HISTORY);
}

export function keepPausedDictation(
  histories: DictationHistories,
  draftKey: string,
  currentDraft: string,
): { histories: DictationHistories; draftText: string } | null {
  const paused = historyFor(histories, draftKey).paused;
  if (!paused) return null;
  return {
    histories: settlePausedDictation(histories, draftKey),
    draftText: joinDictation(currentDraft, paused.transcript),
  };
}
