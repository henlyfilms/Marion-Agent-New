import { describe, expect, it } from "vitest";
import {
  decodeLearnFromChatResult,
  decodeLearningChange,
  decodeLearningOverview,
  decodeLearningResult,
  decodeLearningSettings,
} from "./learning-decoding";

const proposal = {
  id: "p1",
  batchId: "b1",
  scope: "agent:pip",
  target: "memory",
  operation: "update",
  targetId: "m1",
  text: "The owner prefers short answers.",
  beforeText: "The owner prefers long answers.",
  reason: "The owner corrected it.",
  evidence: [{ agentId: "pip", threadId: null, messageId: "message-1" }],
  relatedIds: [],
  signal: "correction",
  durability: "durable",
  confidence: 85,
  status: "pending",
  createdAt: "2026-11-28T12:00:00.000Z",
  decidedAt: null,
};

const revision = {
  id: "r1",
  proposalId: "p0",
  batchId: "b0",
  scope: "universal",
  target: "lesson",
  operation: "add",
  entityKind: "universal-memory",
  entityId: "umem-1",
  beforeText: null,
  afterText: "Lesson: read the first error first.",
  appliedAt: "2026-11-28T12:00:00.000Z",
  rolledBackAt: null,
};

const regression = {
  proposalId: "p2",
  scope: "agent:pip",
  target: "lesson",
  operation: "add",
  beforeText: null,
  afterText: "Lesson: run the slow suite first.",
  beforeTurns: 8,
  beforeFailures: 1,
  afterTurns: 8,
  afterFailures: 5,
  reverted: true,
  checkedAt: "2026-11-29T12:00:00.000Z",
};

const overview = {
  settings: {
    enabled: true,
    consolidation: false,
    autoSaveMemories: true,
    learnEveryTurn: false,
    agentsOff: ["quokka"],
  },
  pending: [proposal],
  history: [revision],
  instructionSplits: [
    {
      agentId: "quokka",
      splitAt: "2026-11-29T10:00:00.000Z",
      files: ["SOUL.md", "MEMORY.md"],
      restoredAt: null,
      keptEdited: [],
      editedCopy: null,
    },
  ],
  regressions: [regression],
  pendingCount: 1,
};

describe("learning decoders", () => {
  it("accepts an overview, no overview, results and changes", () => {
    expect(decodeLearningOverview(overview)).toEqual(overview);
    expect(decodeLearningOverview(null)).toBeNull();
    expect(decodeLearningResult({ ok: true })).toEqual({ ok: true });
    expect(decodeLearningResult({ ok: false, reason: "locked" })).toEqual({ ok: false, reason: "locked" });
    expect(decodeLearnFromChatResult("started")).toBe("started");
    expect(decodeLearningChange({ pendingCount: 3 })).toEqual({ pendingCount: 3 });
    expect(decodeLearningSettings(overview.settings)).toEqual(overview.settings);
  });

  it("refuses unknown kinds, bad scopes, long text and bad counts", () => {
    expect(() => decodeLearningOverview({ ...overview, pending: [{ ...proposal, status: "maybe" }] })).toThrow();
    expect(() => decodeLearningOverview({ ...overview, pending: [{ ...proposal, scope: "team" }] })).toThrow();
    expect(() => decodeLearningOverview({ ...overview, pending: [{ ...proposal, text: "x".repeat(601) }] })).toThrow();
    expect(() => decodeLearningOverview({ ...overview, pending: [{ ...proposal, confidence: 101 }] })).toThrow();
    expect(() => decodeLearningOverview({ ...overview, history: [{ ...revision, entityKind: "file" }] })).toThrow();
    expect(() => decodeLearningOverview({ ...overview, pendingCount: -1 })).toThrow();
    expect(() => decodeLearningOverview({ ...overview, regressions: [{ ...regression, reverted: "yes" }] })).toThrow();
    expect(() =>
      decodeLearningOverview({ ...overview, regressions: [{ ...regression, afterFailures: -2 }] }),
    ).toThrow();
    expect(() => decodeLearningOverview({ ...overview, regressions: undefined })).toThrow();
    expect(() => decodeLearningOverview({ ...overview, instructionSplits: undefined })).toThrow();
    expect(() =>
      decodeLearningOverview({
        ...overview,
        instructionSplits: [{ ...overview.instructionSplits[0], files: ["AGENTS.md"] }],
      }),
    ).toThrow();
    expect(() => decodeLearningResult({ ok: false, reason: "nope" })).toThrow();
    expect(() => decodeLearnFromChatResult("later")).toThrow();
    expect(() => decodeLearningSettings({ enabled: "yes", consolidation: false, agentsOff: [] })).toThrow();
  });
});
