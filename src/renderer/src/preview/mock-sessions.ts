import type {
  ConversationMessage,
  ConversationWorkRun,
  ConversationWorkRunProvider,
  MarionDesktopApi,
  SessionList,
  SessionRow,
} from "@marion/contracts/ipc";
import { CONVERSATION_WORK_RUN_ITEM_TYPE } from "@marion/contracts/ipc";

const MINUTE = 60_000;
const BUILDER_AGENT = "sales";
const BUILDER_THREAD = "thread-sales";

const PROVIDER = {
  claude: "claude",
  codex: "codex",
  gemini: "antigravity",
  antigravity: "antigravity",
  opencode: "opencode",
  ollama: "ollama",
} as const satisfies Record<ConversationWorkRunProvider, SessionRow["provider"]>;

function at(now: number, minutesAgo: number): string {
  return new Date(now - minutesAgo * MINUTE).toISOString();
}

function previewWorkRuns(now = Date.now()): ConversationWorkRun[] {
  return [
    {
      id: "a1b2c3d4",
      kind: "coder",
      provider: "claude",
      model: "claude-opus-5-5",
      effort: "medium",
      title: "Add the usage wheels to the work card and keep them after a restart",
      folder: "/Users/henly/Code/marion-agent",
      url: null,
      marionCodeThreadId: "preview-thread-a1b2c3d4",
      status: "running",
      startedAt: at(now, 18),
      endedAt: null,
      steps: [{ id: "a1b2c3d4:0", kind: "start", detail: "/Users/henly/Code/marion-agent" }],
      error: null,
      context: { used: 312_400, window: 1_000_000 },
      usage: {
        tokens: { input: 48_210, cached: 1_284_000, cacheWrite: 96_400, output: 38_900, reasoning: 12_300 },
        costUsd: 3.42,
        limit: { kind: "five-hour", startPercent: 21, usedPercent: 34, resetsAt: now + 132 * MINUTE },
        taskPercent: 13,
        taskBasis: "limit",
        sessions: 3,
        contextTokens: 312_400,
      },
    },
    {
      id: "e5f6a7b8",
      kind: "coder",
      provider: "codex",
      model: "gpt-6.2-sol",
      effort: "medium",
      title: "Fix the flaky import test in the bot export importer",
      folder: "/Users/henly/Code/marion-agent",
      url: null,
      status: "completed",
      startedAt: at(now, 95),
      endedAt: at(now, 71),
      steps: [
        { id: "e5f6a7b8:0", kind: "start", detail: "/Users/henly/Code/marion-agent" },
        { id: "e5f6a7b8:1", kind: "finish", detail: "" },
      ],
      error: null,
      usage: {
        tokens: { input: 61_300, cached: 402_000, cacheWrite: 0, output: 21_700, reasoning: 9_100 },
        costUsd: null,
        limit: null,
        taskPercent: 10,
        taskBasis: "tokens",
        sessions: 1,
        contextTokens: 88_100,
      },
    },
    {
      id: "c9d0e1f2",
      kind: "cloud",
      provider: "claude",
      model: null,
      effort: null,
      title: "Ship the Sessions view behind the rail",
      folder: "/Users/henly/Code/marion-agent",
      url: "https://claude.ai/code/session_01PreviewCloudSession",
      status: "completed",
      startedAt: at(now, 240),
      endedAt: at(now, 239),
      steps: [
        { id: "c9d0e1f2:0", kind: "launch-repo", detail: "henly/marion-agent" },
        { id: "c9d0e1f2:1", kind: "link", detail: "https://claude.ai/code/session_01PreviewCloudSession" },
      ],
      error: null,
    },
    {
      id: "f3a4b5c6",
      kind: "coder",
      provider: "gemini",
      model: "gemini-4-neon",
      effort: "medium",
      title: "Draft release notes from the merged pull requests",
      folder: "/Users/henly/Code/marion-agent",
      url: null,
      status: "failed",
      startedAt: at(now, 1_500),
      endedAt: at(now, 1_492),
      steps: [
        { id: "f3a4b5c6:0", kind: "start", detail: "/Users/henly/Code/marion-agent" },
        { id: "f3a4b5c6:1", kind: "error", detail: "Gemini reached its usage limit. Try again after it resets." },
      ],
      error: "Gemini reached its usage limit. Try again after it resets.",
      usage: {
        tokens: { input: 9_800, cached: 30_200, cacheWrite: 0, output: 2_400, reasoning: 600 },
        costUsd: null,
        limit: null,
        taskPercent: 1,
        taskBasis: "tokens",
        sessions: 1,
        contextTokens: null,
      },
    },
    {
      id: "a7b8c9d0",
      kind: "coder",
      provider: "antigravity",
      model: "gemini-4-neon",
      effort: "medium",
      title: "Check the importer against three old export files",
      folder: "/Users/henly/Code/marion-agent",
      url: null,
      marionCodeThreadId: "preview-thread-a7b8c9d0",
      status: "completed",
      startedAt: at(now, 410),
      endedAt: at(now, 398),
      steps: [
        { id: "a7b8c9d0:0", kind: "start", detail: "/Users/henly/Code/marion-agent" },
        { id: "a7b8c9d0:1", kind: "finish", detail: "" },
      ],
      error: null,
    },
    {
      id: "b1c2d3e4",
      kind: "coder",
      provider: "opencode",
      model: null,
      effort: null,
      title: "Rename the session filter keys",
      folder: "/Users/henly/Code/marion-agent",
      url: null,
      marionCodeThreadId: "preview-thread-b1c2d3e4",
      status: "completed",
      startedAt: at(now, 620),
      endedAt: at(now, 611),
      steps: [
        { id: "b1c2d3e4:0", kind: "start", detail: "/Users/henly/Code/marion-agent" },
        { id: "b1c2d3e4:1", kind: "finish", detail: "" },
      ],
      error: null,
    },
    {
      id: "d5e6f7a8",
      kind: "coder",
      provider: "ollama",
      model: null,
      effort: null,
      title: "Sort the changelog entries by date",
      folder: "/Users/henly/Code/marion-agent",
      url: null,
      status: "stopped",
      startedAt: at(now, 800),
      endedAt: at(now, 797),
      steps: [
        { id: "d5e6f7a8:0", kind: "start", detail: "/Users/henly/Code/marion-agent" },
        { id: "d5e6f7a8:1", kind: "stop", detail: "" },
      ],
      error: null,
    },
  ];
}

export function previewWorkRunMessages(now = Date.now()): ConversationMessage[] {
  return previewWorkRuns(now)
    .toReversed()
    .map((run) => ({
      id: `work-run:${run.id}`,
      turnId: `turn-${run.id}`,
      author: "system",
      source: "system",
      status: "completed",
      createdAt: run.startedAt,
      itemType: CONVERSATION_WORK_RUN_ITEM_TYPE,
      text: run.title,
      workRun: run,
    }));
}

function builderRow(run: ConversationWorkRun): SessionRow {
  return {
    id: `work-run:${run.id}`,
    kind: run.kind === "cloud" ? "cloud" : "builder",
    agentId: BUILDER_AGENT,
    threadId: BUILDER_THREAD,
    taskId: null,
    messageId: `work-run:${run.id}`,
    provider: PROVIDER[run.provider],
    model: run.model,
    effort: run.effort,
    title: run.title,
    folder: run.folder,
    url: run.url,
    status: run.status,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    context: run.context ?? null,
    usage: run.usage ?? null,
    costEstimated: false,
  };
}

function reporterRows(now: number): SessionRow[] {
  const reporter = (row: Partial<SessionRow> & Pick<SessionRow, "id" | "agentId" | "provider" | "model">) => ({
    kind: "reporter" as const,
    threadId: `thread-${row.agentId}`,
    taskId: null,
    messageId: null,
    effort: "medium" as const,
    title: null,
    folder: null,
    url: null,
    status: "active" as const,
    startedAt: at(now, 300),
    endedAt: null,
    context: null,
    usage: null,
    costEstimated: true,
    ...row,
  });
  return [
    reporter({
      id: "provider:sales-current",
      agentId: "sales",
      provider: "antigravity",
      model: "gemini-4-neon",
      startedAt: at(now, 26),
      usage: {
        tokens: { input: 18_400, cached: 210_000, cacheWrite: 0, output: 6_200, reasoning: 1_900 },
        costUsd: 0.21,
        limit: null,
        taskPercent: 3,
        taskBasis: "tokens",
        sessions: 1,
        contextTokens: null,
      },
    }),
    reporter({
      id: "provider:chief-current",
      agentId: "chief",
      provider: "codex",
      model: "gpt-6.2-sol",
      startedAt: at(now, 180),
      usage: {
        tokens: { input: 42_000, cached: 655_000, cacheWrite: 0, output: 14_800, reasoning: 5_100 },
        costUsd: 0.29,
        limit: null,
        taskPercent: 7,
        taskBasis: "tokens",
        sessions: 1,
        contextTokens: null,
      },
    }),
    reporter({
      id: "provider:research-side",
      agentId: "research",
      provider: "claude",
      model: "claude-opus-5-5",
      taskId: "task-research-pricing",
      threadId: "thread-research-pricing",
      title: "Compare the three pricing pages",
      status: "inactive",
      startedAt: at(now, 2_900),
      endedAt: at(now, 2_840),
      usage: {
        tokens: { input: 5_200, cached: 98_000, cacheWrite: 22_000, output: 3_900, reasoning: 0 },
        costUsd: 0.47,
        limit: null,
        taskPercent: 2,
        taskBasis: "tokens",
        sessions: 1,
        contextTokens: null,
      },
    }),
  ];
}

function previewSessionList(now = Date.now()): SessionList {
  const sessions = [...previewWorkRuns(now).map(builderRow), ...reporterRows(now)].toSorted((left, right) =>
    right.startedAt.localeCompare(left.startedAt),
  );
  return { sessions, truncated: false };
}

export function createMockSessions(): MarionDesktopApi["sessions"] {
  const now = Date.now();
  return { list: async () => previewSessionList(now) };
}
