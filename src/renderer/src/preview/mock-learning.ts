import type { LearningOverview, MarionDesktopApi } from "@marion/contracts/ipc";

const PREVIEW_LEARNING: LearningOverview = {
  settings: {
    enabled: true,
    consolidation: true,
    learnEveryTurn: true,
    agentsOff: [],
    channelSearch: false,
    otherChatsSearch: false,
    skillProposals: true,
  },
  history: [
    {
      id: "preview-revision-1",
      proposalId: "preview-learning-0",
      batchId: "preview-batch-0",
      scope: "universal",
      target: "lesson",
      operation: "add",
      entityKind: "universal-memory",
      entityId: "umem-preview",
      beforeText: null,
      afterText: "Lesson: When a build fails, read the first error first.",
      appliedAt: "2030-01-01T03:04:05.000Z",
      rolledBackAt: null,
    },
  ],
  dropped: [
    {
      proposalId: "preview-learning-1",
      scope: "agent:preview-agent",
      target: "memory",
      operation: "add",
      text: "The deploy password is in the notes.",
      reason: "locked_rule",
      droppedAt: "2030-01-02T03:04:05.000Z",
    },
  ],
  unsplitInstructions: [{ agentId: "preview-agent-2", reason: "no-sections" }],
  instructionSplits: [
    {
      agentId: "preview-agent",
      splitAt: "2030-01-01T02:04:05.000Z",
      files: ["SOUL.md", "MEMORY.md"],
      restoredAt: null,
      keptEdited: [],
      editedCopy: null,
    },
  ],
  regressions: [
    {
      proposalId: "preview-learning-2",
      scope: "agent:preview-agent",
      target: "lesson",
      operation: "add",
      beforeText: null,
      afterText: "Lesson: When a build fails, skip the tests and push at once.",
      beforeTurns: 8,
      beforeFailures: 0,
      afterTurns: 8,
      afterFailures: 4,
      reverted: true,
      checkedAt: "2030-01-02T03:04:05.000Z",
    },
  ],
  conflicts: [
    {
      id: "preview-conflict-1",
      scope: "agent:preview-agent",
      kind: "memory",
      method: "rule",
      keptText: "Never use tabs for indentation.",
      markedText: "Always use tabs for indentation.",
      retired: true,
      revisionId: "preview-revision-1",
      restoredAt: null,
      detectedAt: "2030-01-02T03:04:05.000Z",
    },
  ],
  skillProposals: [
    {
      proposalId: "preview-skill-proposal-1",
      agentId: "preview-agent",
      skillId: "local-skill-preview",
      skillName: "Release check",
      universal: true,
      beforeText: "Run the release checks in order.",
      afterText: "Run the release checks in order.\n\n## Learned notes\n\n- Check the disk space before a build.\n",
      createdAt: "2030-01-02T03:04:05.000Z",
    },
  ],
};

export function mockLearning(): MarionDesktopApi["learning"] {
  let overview = structuredClone(PREVIEW_LEARNING);
  const listeners = new Set<() => void>();
  const change = (next: Partial<LearningOverview>) => {
    overview = { ...overview, ...next };
    for (const listener of listeners) listener();
    return { ok: true } as const;
  };
  return {
    overview: async () => structuredClone(overview),
    undo: async (input) => {
      const at = new Date().toISOString();
      if ("instructionSplitAgentId" in input) {
        const split = overview.instructionSplits.find((entry) => entry.agentId === input.instructionSplitAgentId);
        if (!split) return { ok: false, reason: "missing" };
        if (split.restoredAt !== null) return { ok: false, reason: "decided" };
        return change({
          instructionSplits: overview.instructionSplits.map((entry) =>
            entry === split ? { ...entry, restoredAt: at } : entry,
          ),
        });
      }
      const chosen = overview.history.filter((revision) =>
        "revisionId" in input ? revision.id === input.revisionId : revision.batchId === input.batchId,
      );
      if (chosen.length === 0) return { ok: false, reason: "missing" };
      const open = new Set(chosen.filter((revision) => revision.rolledBackAt === null));
      if (open.size === 0) return { ok: false, reason: "decided" };
      return change({
        history: overview.history.map((revision) =>
          open.has(revision) ? { ...revision, rolledBackAt: at } : revision,
        ),
      });
    },
    setSettings: async (settings) => {
      change({ settings: structuredClone(settings) });
      return structuredClone(settings);
    },
    learnFromChat: async ({ agentId }) =>
      overview.settings.enabled && !overview.settings.agentsOff.includes(agentId) ? "started" : "off",
    decideSkillProposal: async ({ proposalId }) => {
      if (!overview.skillProposals.some((proposal) => proposal.proposalId === proposalId))
        return { ok: false, reason: "missing" };
      return change({ skillProposals: overview.skillProposals.filter((entry) => entry.proposalId !== proposalId) });
    },
    onChanged: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
