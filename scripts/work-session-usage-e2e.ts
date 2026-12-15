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
import { type BuilderThreadHarness, runBuilder, startBuilderThreadHarness } from "./builder-thread-fakes/harness";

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

async function relayRun(
  harness: BuilderThreadHarness,
): Promise<{ progress: CoderRunUsage[]; report: CoderRunReport; folder: string }> {
  const folder = harness.repository("usage-project");
  const relay = harness.relay();
  await Effect.runPromise(relay.load());
  const { report, progress } = await runBuilder(
    relay,
    harness.run(folder, {
      runId: "e2erun01",
      agentId: "agent-reporter",
      provider: "claude",
      model: "claude-opus-5-5",
      prompt: "FAKE:USAGE Build it",
      newSession: true,
      label: "Claude Code",
    }),
  );
  return { progress, report, folder };
}

async function relayChecks(harness: BuilderThreadHarness): Promise<{ report: CoderRunReport; folder: string }> {
  const { progress, report, folder } = await relayRun(harness);
  equal("relay: the run completes", [report.status, report.text, report.error], ["completed", "Claude done", null]);
  check("relay: live usage arrives while the run streams", progress.length >= 1, progress.length);
  check(
    "relay: live usage is throttled",
    progress.length <= 2,
    progress.map((entry) => entry.usage?.tokens),
  );
  equal("relay: final report carries the full token usage", report.usage?.usage?.tokens, {
    input: 15,
    cached: 80_000,
    cacheWrite: 24_000,
    output: 1_300,
    reasoning: 0,
  });
  equal("relay: final report carries the reported cost", report.usage?.usage?.costUsd, 1.234);
  equal("relay: main session and no subagent", report.usage?.usage?.sessions, 1);
  equal("relay: context of the turn in the reported 1M window", report.usage?.context, {
    used: 105_315,
    window: 1_000_000,
  });
  check(
    "relay: ring from cost-weighted tokens",
    report.usage?.usage?.taskBasis === "tokens" && (report.usage.usage.taskPercent ?? 0) > 0,
    report.usage?.usage,
  );
  check(
    "relay: report names its Marion Code thread",
    /^thread:/u.test(report.usage?.marionCodeThreadId ?? ""),
    report.usage,
  );
  return { report, folder };
}

async function sessionListChecks(root: string, folder: string, report: CoderRunReport): Promise<SessionList> {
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
    folder,
    step: { kind: "start", detail: folder },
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
  const harness = await startBuilderThreadHarness("marion-work-session-usage");
  try {
    const { report, folder } = await relayChecks(harness);
    list = await sessionListChecks(root, folder, report);
  } catch (caught) {
    error = caught instanceof Error ? (caught.stack ?? caught.message) : String(caught);
  } finally {
    await harness.dispose();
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
