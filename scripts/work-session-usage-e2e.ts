import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  CONVERSATION_WORK_RUN_ITEM_TYPE,
  type ConversationMessage,
  type ConversationWorkRun,
  isConversationWorkRun,
  isSessionList,
  type SessionList,
} from "@marion/contracts/ipc";
import { Effect } from "effect";
import type { CoderRunReport, CoderRunUsage } from "../src/backend/agent/personal-tools";
import { endWorkRun, startWorkRun, workRunMessageId } from "../src/backend/agent/work-run-cards";
import { AgentStore } from "../src/backend/agent-store";
import { runCauseEffect } from "../src/backend/effect-boundary";
import { MarionDatabase } from "../src/backend/marion-database";
import type { CoderProcessRunner } from "../src/main/coder-cli";
import { parseCoderOutput } from "../src/main/coder-cli";
import { CoderRelay } from "../src/main/coder-relay";

const OUT = resolve(import.meta.dirname, "../.marion-build/work-session-usage-e2e");

interface Check {
  name: string;
  passed: boolean;
  detail?: unknown;
}

const checks: Check[] = [];

function check(name: string, passed: boolean, detail?: unknown): void {
  checks.push(passed ? { name, passed } : { name, passed, detail });
}

function equal(name: string, actual: unknown, expected: unknown): void {
  check(name, isDeepStrictEqual(actual, expected), { actual, expected });
}

const lines = (values: readonly unknown[]) => values.map((value) => `${JSON.stringify(value)}\n`);

const CLAUDE_LINES = lines([
  { type: "system", subtype: "init", model: "claude-opus-5-5" },
  {
    type: "rate_limit_event",
    rate_limit_info: { rateLimitType: "five_hour", utilization: 0.62, resetsAt: 1_900_000_000 },
  },
  {
    type: "assistant",
    parent_tool_use_id: null,
    message: {
      id: "m1",
      model: "claude-opus-5-5",
      usage: { input_tokens: 10, cache_creation_input_tokens: 20_000, cache_read_input_tokens: 0, output_tokens: 300 },
    },
  },
  {
    type: "assistant",
    parent_tool_use_id: null,
    message: {
      id: "m1",
      model: "claude-opus-5-5",
      usage: { input_tokens: 10, cache_creation_input_tokens: 20_000, cache_read_input_tokens: 0, output_tokens: 300 },
    },
  },
  {
    type: "assistant",
    parent_tool_use_id: "toolu_subagent_1",
    message: {
      id: "s1",
      model: "claude-haiku-5-5",
      usage: {
        input_tokens: 4,
        cache_creation_input_tokens: 3_000,
        cache_read_input_tokens: 9_000,
        output_tokens: 500,
      },
    },
  },
  {
    type: "assistant",
    parent_tool_use_id: null,
    message: {
      id: "m2",
      model: "claude-opus-5-5",
      usage: {
        input_tokens: 5,
        cache_creation_input_tokens: 4_000,
        cache_read_input_tokens: 80_000,
        output_tokens: 1_000,
      },
    },
  },
  {
    type: "rate_limit_event",
    rate_limit_info: { rateLimitType: "five_hour", utilization: 0.7, resetsAt: 1_900_000_000 },
  },
  {
    type: "result",
    result: "Claude done",
    session_id: "claude-session-1",
    is_error: false,
    total_cost_usd: 1.234,
    modelUsage: {
      "claude-opus-5-5": {
        inputTokens: 15,
        outputTokens: 1_300,
        cacheReadInputTokens: 80_000,
        cacheCreationInputTokens: 24_000,
        costUSD: 1.1,
        contextWindow: 1_000_000,
      },
      "claude-haiku-5-5": {
        inputTokens: 4,
        outputTokens: 500,
        cacheReadInputTokens: 9_000,
        cacheCreationInputTokens: 3_000,
        costUSD: 0.134,
        contextWindow: 200_000,
      },
    },
  },
]);

const CODEX_LINES = lines([
  { type: "thread.started", thread_id: "codex-thread-1" },
  { type: "item.started", item: { id: "collab-1", type: "collab_tool_call", tool: "spawn_agent" } },
  {
    type: "turn.completed",
    usage: { input_tokens: 55_000, cached_input_tokens: 40_000, output_tokens: 5_000, reasoning_output_tokens: 2_000 },
  },
  { type: "item.completed", item: { type: "agent_message", text: "Codex done" } },
]);

const GEMINI_OUTPUT = JSON.stringify({
  response: "Gemini done",
  session_id: "gemini-session-1",
  stats: {
    models: {
      "gemini-4-neon": {
        api: { totalRequests: 3 },
        tokens: { prompt: 50_000, candidates: 2_000, total: 52_428, cached: 30_000, thoughts: 428, tool: 0 },
      },
    },
  },
});

function claudeParsing(): void {
  const parsed = parseCoderOutput("claude", CLAUDE_LINES.join(""), "claude-opus-5-5");
  const usage = parsed.usage?.usage;
  equal("claude: text and session", [parsed.text, parsed.sessionId], ["Claude done", "claude-session-1"]);
  equal("claude: tokens sum every model, subagents included", usage?.tokens, {
    input: 19,
    cached: 89_000,
    cacheWrite: 27_000,
    output: 1_800,
    reasoning: 0,
  });
  equal("claude: reported cost", usage?.costUsd, 1.234);
  equal("claude: main session plus one subagent", usage?.sessions, 2);
  equal("claude: context of the newest main request in the 1M window", parsed.usage?.context, {
    used: 85_005,
    window: 1_000_000,
  });
  equal("claude: five-hour limit moved 62% to 70%", usage?.limit, {
    kind: "five-hour",
    startPercent: 62,
    usedPercent: 70,
    resetsAt: 1_900_000_000_000,
  });
  check(
    "claude: ring shows the share of the limit",
    usage?.taskBasis === "limit" && Math.round(usage.taskPercent) === 8,
    usage,
  );
}

function codexParsing(): void {
  const parsed = parseCoderOutput("codex", CODEX_LINES.join(""), "gpt-6.2-sol");
  const usage = parsed.usage?.usage;
  equal("codex: text and thread", [parsed.text, parsed.sessionId], ["Codex done", "codex-thread-1"]);
  equal("codex: fresh input excludes cache reads", usage?.tokens, {
    input: 15_000,
    cached: 40_000,
    cacheWrite: 0,
    output: 5_000,
    reasoning: 2_000,
  });
  equal("codex: one subagent", usage?.sessions, 2);
  equal("codex: no window reported, so no context ratio", parsed.usage?.context, null);
  check("codex: ring from cost-weighted tokens", usage?.taskBasis === "tokens" && (usage?.taskPercent ?? 0) > 0, usage);
}

function geminiParsing(): void {
  const parsed = parseCoderOutput("gemini", GEMINI_OUTPUT, "gemini-4-neon");
  equal("gemini: tokens with thoughts in output", parsed.usage?.usage?.tokens, {
    input: 20_000,
    cached: 30_000,
    cacheWrite: 0,
    output: 2_428,
    reasoning: 428,
  });
  equal("gemini: model", parsed.usage?.model, "gemini-4-neon");
}

function fakeRunner(chunks: readonly string[]): CoderProcessRunner {
  return {
    run: (_command, _cwd, _signal, onStdout) =>
      Effect.sync(() => {
        for (const chunk of chunks) onStdout?.(chunk);
        return { exitCode: 0, stdout: chunks.join(""), stderr: "" };
      }),
  };
}

function splitInHalves(values: readonly string[]): string[] {
  return values.flatMap((line) => [
    line.slice(0, Math.floor(line.length / 2)),
    line.slice(Math.floor(line.length / 2)),
  ]);
}

async function relayRun(root: string): Promise<{ progress: CoderRunUsage[]; report: CoderRunReport }> {
  const relay = new CoderRelay({
    path: join(root, "coder-folders.json"),
    stateDirectory: root,
    runner: fakeRunner(splitInHalves(CLAUDE_LINES)),
  });
  const progress: CoderRunUsage[] = [];
  const report = await new Promise<CoderRunReport>((done, fail) => {
    Effect.runPromise(
      relay.start(
        {
          runId: "e2erun01",
          agentId: "agent-reporter",
          provider: "claude",
          model: "claude-opus-5-5",
          effort: "medium",
          folder: root,
          prompt: "Build it",
          newSession: true,
          label: "Claude Code",
          mcpServers: {},
          addDirs: [],
        },
        done,
        (usage) => progress.push(usage),
      ),
    ).catch(fail);
  });
  return { progress, report };
}

async function relayChecks(root: string): Promise<CoderRunReport> {
  const { progress, report } = await relayRun(root);
  check("relay: live usage arrives while the run streams", progress.length >= 1, progress.length);
  check(
    "relay: live usage is throttled",
    progress.length <= 2,
    progress.map((entry) => entry.usage?.tokens),
  );
  equal("relay: final report carries the full usage", report.usage?.usage?.costUsd, 1.234);
  return report;
}

async function sessionListChecks(root: string, report: CoderRunReport): Promise<SessionList> {
  const database = new MarionDatabase(join(root, "state"));
  const store = new AgentStore(join(root, "state"), join(root, "home"), database);
  await runCauseEffect(store.initialize());
  const agent = await runCauseEffect(
    store.createAgent({ name: "Reporter", description: "Relays work", avatarSeed: "reporter", avatarHue: null }),
  );
  const threadId = store.ensureThreadIdNow(agent.id);
  const started = startWorkRun({
    id: report.runId,
    kind: "coder",
    provider: "claude",
    model: "claude-opus-5-5",
    effort: "medium",
    title: "Build it",
    folder: root,
    step: { kind: "start", detail: root },
  });
  const ended = endWorkRun(started, {
    status: report.status,
    error: null,
    context: report.usage?.context ?? null,
    usage: report.usage?.usage ?? null,
  });
  const cloud = endWorkRun(
    startWorkRun({
      id: "cloud001",
      kind: "cloud",
      provider: "claude",
      model: null,
      effort: null,
      title: "Ship it on GitHub",
      folder: root,
      step: { kind: "launch-repo", detail: "henly/marion-agent" },
    }),
    { status: "completed", error: null, url: "https://claude.ai/code/session_01E2eCloud" },
  );
  const card = (run: ConversationWorkRun): ConversationMessage => ({
    id: workRunMessageId(run.id),
    turnId: "turn-1",
    author: "system",
    source: "system",
    status: "completed",
    createdAt: run.startedAt,
    itemType: CONVERSATION_WORK_RUN_ITEM_TYPE,
    text: run.title,
    workRun: run,
  });
  database.persistConversationChanges({
    agentId: agent.id,
    threadId,
    activeTurnId: null,
    changedMessages: [card(ended), card(cloud)],
    eventType: "work-run.ended",
  });
  const session = database.bindProviderSession({
    threadId,
    provider: "antigravity",
    externalSessionId: "gemini-chat-1",
    model: "gemini-4-neon",
    effort: "medium",
  });
  database.usage.startTurn(agent.id, session.id, "turn-1", "antigravity", "gemini-4-neon");
  database.usage.record({
    agentId: agent.id,
    sessionId: session.id,
    turnId: "turn-1",
    provider: "antigravity",
    model: "gemini-4-neon",
    counterId: `${session.id}:e2e`,
    tokens: { uncachedInput: 1_000, cachedInput: 20_000, cacheCreation: 0, output: 800 },
    baseline: false,
  });
  const list = database.listSessions();
  check("sessions: list decodes at the preload boundary", isSessionList(list), list);
  const builder = list.sessions.find((row) => row.kind === "builder");
  const cloudRow = list.sessions.find((row) => row.kind === "cloud");
  const reporter = list.sessions.find((row) => row.kind === "reporter");
  equal("sessions: builder row keeps the usage of the card", builder?.usage, report.usage?.usage);
  equal(
    "sessions: builder row opens the card",
    [builder?.agentId, builder?.messageId],
    [agent.id, workRunMessageId(report.runId)],
  );
  equal("sessions: cloud row has its claude.ai link", cloudRow?.url, "https://claude.ai/code/session_01E2eCloud");
  equal("sessions: reporter row sums the usage records", reporter?.usage?.tokens, {
    input: 1_000,
    cached: 20_000,
    cacheWrite: 0,
    output: 800,
    reasoning: 0,
  });
  equal(
    "sessions: reporter row is the agent's active provider session",
    [reporter?.provider, reporter?.status],
    ["antigravity", "active"],
  );
  const plan = database.connection
    .prepare(
      "EXPLAIN QUERY PLAN SELECT message_id FROM projection_thread_messages WHERE item_type = 'work_run' ORDER BY created_at DESC",
    )
    .all()
    .map((row) => String(row.detail));
  check(
    "sessions: work runs read the partial index",
    plan.some((detail) => detail.includes("thread_messages_work_runs")),
    plan,
  );
  const stored = database
    .readConversation(agent.id, threadId)
    .messages.find((message) => message.id === workRunMessageId(report.runId));
  check(
    "sessions: finished card keeps its wheels after a reopen",
    isConversationWorkRun(stored?.workRun) && isDeepStrictEqual(stored.workRun.usage, report.usage?.usage),
    stored?.workRun,
  );
  database.close();
  return list;
}

async function main(): Promise<void> {
  mkdirSync(OUT, { recursive: true });
  const root = await mkdtemp(join(tmpdir(), "marion-work-session-usage-"));
  let error: string | undefined;
  let list: SessionList | undefined;
  try {
    claudeParsing();
    codexParsing();
    geminiParsing();
    const report = await relayChecks(root);
    list = await sessionListChecks(root, report);
  } catch (caught) {
    error = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  const passed = error === undefined && checks.every((entry) => entry.passed);
  const result = { passed, checks, sessions: list?.sessions.length ?? 0, ...(error ? { error } : {}) };
  writeFileSync(join(OUT, "report.json"), `${JSON.stringify(result, null, 2)}\n`);
  for (const entry of checks) process.stdout.write(`${entry.passed ? "ok  " : "FAIL"} ${entry.name}\n`);
  if (error) process.stdout.write(`${error}\n`);
  process.stdout.write(`Wrote ${join(OUT, "report.json")}\n`);
  if (!passed) process.exitCode = 1;
}

await main();
