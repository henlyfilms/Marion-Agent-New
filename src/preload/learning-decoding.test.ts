import { describe, expect, it } from "vitest";
import {
  decodeLearnFromChatResult,
  decodeLearningOverview,
  decodeLearningResult,
  decodeLearningSettings,
} from "./learning-decoding";

const dropped = {
  proposalId: "p1",
  scope: "agent:pip",
  target: "memory",
  operation: "add",
  text: "The deploy password is in the notes.",
  reason: "locked_rule",
  droppedAt: "2026-11-28T12:00:00.000Z",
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
    learnEveryTurn: false,
    agentsOff: ["quokka"],
    channelSearch: true,
    otherChatsSearch: false,
    skillProposals: true,
  },
  history: [revision],
  dropped: [dropped],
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
  unsplitInstructions: [{ agentId: "pip", reason: "no-sections" }],
  regressions: [regression],
  conflicts: [
    {
      id: "c1",
      scope: "agent:pip",
      kind: "memory",
      method: "rule",
      keptText: "Never use tabs.",
      markedText: "Always use tabs.",
      retired: true,
      revisionId: "r9",
      restoredAt: null,
      detectedAt: "2026-11-29T12:00:00.000Z",
    },
  ],
  skillProposals: [
    {
      proposalId: "p9",
      agentId: "pip",
      skillId: "local-skill-1",
      skillName: "Deploy",
      universal: true,
      beforeText: "Run the deploy.",
      afterText: "Run the deploy.\n\n## Learned notes\n\n- Check the cache first.\n",
      createdAt: "2026-11-29T12:00:00.000Z",
    },
  ],
};

describe("learning decoders", () => {
  it("accepts an overview, no overview, and results", () => {
    expect(decodeLearningOverview(overview)).toEqual(overview);
    expect(decodeLearningOverview(null)).toBeNull();
    expect(decodeLearningResult({ ok: true })).toEqual({ ok: true });
    expect(decodeLearningResult({ ok: false, reason: "locked" })).toEqual({ ok: false, reason: "locked" });
    expect(decodeLearnFromChatResult("started")).toBe("started");
    expect(decodeLearningSettings(overview.settings)).toEqual(overview.settings);
  });

  it("refuses unknown kinds, bad scopes, long text and bad counts", () => {
    expect(() => decodeLearningOverview({ ...overview, dropped: [{ ...dropped, reason: "maybe" }] })).toThrow();
    expect(() => decodeLearningOverview({ ...overview, dropped: [{ ...dropped, scope: "team" }] })).toThrow();
    expect(() => decodeLearningOverview({ ...overview, dropped: [{ ...dropped, text: "x".repeat(601) }] })).toThrow();
    expect(() => decodeLearningOverview({ ...overview, dropped: undefined })).toThrow();
    expect(() =>
      decodeLearningOverview({ ...overview, unsplitInstructions: [{ agentId: "pip", reason: "later" }] }),
    ).toThrow();
    expect(() => decodeLearningOverview({ ...overview, history: [{ ...revision, entityKind: "file" }] })).toThrow();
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
    expect(() => decodeLearningSettings({ ...overview.settings, channelSearch: undefined })).toThrow();
    expect(() => decodeLearningSettings({ ...overview.settings, skillProposals: "on" })).toThrow();
    expect(() =>
      decodeLearningOverview({ ...overview, conflicts: [{ ...overview.conflicts[0], kind: "file" }] }),
    ).toThrow();
    expect(() =>
      decodeLearningOverview({ ...overview, skillProposals: [{ ...overview.skillProposals[0], universal: 1 }] }),
    ).toThrow();
    expect(() => decodeLearningOverview({ ...overview, conflicts: undefined })).toThrow();
  });
});
