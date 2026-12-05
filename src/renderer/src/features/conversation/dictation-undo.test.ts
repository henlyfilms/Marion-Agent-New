import { describe, expect, it } from "vitest";
import {
  canRedoDictation,
  canUndoDictation,
  type DictationHistories,
  type DictationRecovery,
  keepPausedDictation,
  noteManualDictationEdit,
  pausedDictation,
  recordDictationEnd,
  redoDictationEnd,
  settlePausedDictation,
  undoDictationEnd,
} from "./dictation-undo";

const stop: DictationRecovery = {
  kind: "stop",
  draftKey: "agent-a",
  draftBefore: "Plan:",
  draftAfter: "Plan: buy milk",
  transcript: "buy milk",
};

const cancel: DictationRecovery = {
  kind: "cancel",
  draftKey: "agent-a",
  draftBefore: "Plan:",
  draftAfter: "Plan:",
  transcript: "call the vet",
};

describe("dictation undo history", () => {
  it("undoes a stop once, restores the draft and pauses the transcript without the microphone", () => {
    const recorded = recordDictationEnd({}, stop);
    const undone = undoDictationEnd(recorded, stop.draftKey, stop.draftAfter);
    expect(undone?.draftText).toBe("Plan:");
    expect(undone?.notice).toBe("undoStop");
    expect(undone && pausedDictation(undone.histories, stop.draftKey)?.transcript).toBe("buy milk");
    expect(undone && undoDictationEnd(undone.histories, stop.draftKey, "Plan:")).toBeNull();
  });

  it("undoes a cancel and keeps the pending transcript recoverable", () => {
    const undone = undoDictationEnd(recordDictationEnd({}, cancel), cancel.draftKey, "Plan:");
    expect(undone?.draftText).toBe("Plan:");
    expect(undone?.notice).toBe("undoCancel");
    expect(undone && pausedDictation(undone.histories, cancel.draftKey)?.transcript).toBe("call the vet");
  });

  it("redoes the cancellation exactly once", () => {
    const undone = undoDictationEnd(recordDictationEnd({}, stop), stop.draftKey, stop.draftAfter);
    if (!undone) throw new Error("expected undo");
    const redone = redoDictationEnd(undone.histories, stop.draftKey, undone.draftText);
    expect(redone?.draftText).toBe("Plan: buy milk");
    expect(redone?.notice).toBe("redoStop");
    expect(redone && pausedDictation(redone.histories, stop.draftKey)).toBeNull();
    expect(redone && redoDictationEnd(redone.histories, stop.draftKey, redone.draftText)).toBeNull();
    expect(redone && canUndoDictation(redone.histories, stop.draftKey)).toBe(true);
  });

  it("clears redo after a manual edit", () => {
    const undone = undoDictationEnd(recordDictationEnd({}, cancel), cancel.draftKey, "Plan:");
    if (!undone) throw new Error("expected undo");
    const edited = noteManualDictationEdit(undone.histories, cancel.draftKey);
    expect(canRedoDictation(edited, cancel.draftKey)).toBe(false);
    expect(redoDictationEnd(edited, cancel.draftKey, "Plan:")).toBeNull();
    expect(pausedDictation(edited, cancel.draftKey)?.transcript).toBe("call the vet");
  });

  it("does nothing when the draft changed after the entry was recorded", () => {
    const recorded = recordDictationEnd({}, stop);
    expect(undoDictationEnd(recorded, stop.draftKey, "")).toBeNull();
    expect(undoDictationEnd(recorded, stop.draftKey, "Plan: buy milk and eggs")).toBeNull();
  });

  it("keeps histories of different chats apart", () => {
    const other: DictationRecovery = { ...stop, draftKey: "agent-b" };
    const both = recordDictationEnd(recordDictationEnd({}, stop), other);
    const undone = undoDictationEnd(both, stop.draftKey, stop.draftAfter);
    if (!undone) throw new Error("expected undo");
    expect(pausedDictation(undone.histories, other.draftKey)).toBeNull();
    expect(canUndoDictation(undone.histories, other.draftKey)).toBe(true);
    expect(undoDictationEnd({}, other.draftKey, stop.draftAfter)).toBeNull();
  });

  it("a newer dictation end replaces the older entry and clears redo", () => {
    const undone = undoDictationEnd(recordDictationEnd({}, stop), stop.draftKey, stop.draftAfter);
    if (!undone) throw new Error("expected undo");
    const next = recordDictationEnd(undone.histories, cancel);
    expect(canRedoDictation(next, stop.draftKey)).toBe(false);
    expect(pausedDictation(next, stop.draftKey)).toBeNull();
    expect(undoDictationEnd(next, stop.draftKey, "Plan:")?.notice).toBe("undoCancel");
  });

  it("keeps the paused transcript in the draft on resume or send", () => {
    const undone = undoDictationEnd(recordDictationEnd({}, cancel), cancel.draftKey, "Plan:");
    if (!undone) throw new Error("expected undo");
    const kept = keepPausedDictation(undone.histories, cancel.draftKey, "Plan: today");
    expect(kept?.draftText).toBe("Plan: today call the vet");
    expect(kept && pausedDictation(kept.histories, cancel.draftKey)).toBeNull();
    expect(kept && canRedoDictation(kept.histories, cancel.draftKey)).toBe(false);
  });

  it("settling a paused transcript drops it and its history", () => {
    const undone = undoDictationEnd(recordDictationEnd({}, cancel), cancel.draftKey, "Plan:");
    if (!undone) throw new Error("expected undo");
    const settled: DictationHistories = settlePausedDictation(undone.histories, cancel.draftKey);
    expect(settled).toEqual({});
  });
});
