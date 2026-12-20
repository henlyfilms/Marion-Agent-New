import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCompaction, AgentRoleMode, AgentSummary } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentClient } from "../agent-client";
import type { ResponseDecoder } from "../protocol";
import { AutoCompactionLedger } from "./auto-compaction-ledger";
import {
  ContextCompaction,
  contextReviewTokens,
  contextRotationAdvice,
  contextRotationTokens,
  effectiveCompactionShare,
  effectiveCompactionTokens,
} from "./context-compaction";
import type { ProviderPort } from "./provider-runtime";

const AGENT_ID = "agent-1";
const THREAD_ID = "thread-1";
const PUBLIC_THREAD = "public-thread";
const MILLION = 1_000_000;

const folders: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })));
});

async function ledgerPath(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "auto-compaction-"));
  folders.push(folder);
  return join(folder, "automatic-compactions.json");
}

class CompactionModeClient extends EventEmitter implements AgentClient {
  readonly provider = "codex";
  readonly running = true;
  readonly contextCompaction?: NonNullable<AgentClient["contextCompaction"]>;
  readonly compactsOnDemand?: boolean;
  readonly #answers: boolean;

  constructor(mode: Pick<AgentClient, "contextCompaction" | "compactsOnDemand">, answers = false) {
    super();
    if (mode.contextCompaction !== undefined) this.contextCompaction = mode.contextCompaction;
    if (mode.compactsOnDemand !== undefined) this.compactsOnDemand = mode.compactsOnDemand;
    this.#answers = answers;
  }

  start(): void {}
  stop() {
    return Effect.void;
  }
  request<T>(_method: string, _params: unknown, decoder: ResponseDecoder<T>) {
    return this.#answers
      ? Effect.sync(() => decoder({}))
      : Effect.die(new Error("The budget rules do not call the provider."));
  }
  notify(): void {}
  respond(): void {}
  respondError(): void {}
}

interface SetupOptions {
  ledger?: AutoCompactionLedger;
  reporterChat?: (agentId: string, threadId: string) => string | null;
  roleMode?: AgentRoleMode;
  compaction?: AgentCompaction;
  provider?: AgentSummary["provider"];
  claudeCompactWindow?: number | null;
  summary?: () => Effect.Effect<string, { readonly cause: unknown }>;
  rotated?: string | null;
  answers?: boolean;
}

function setup(
  mode: Pick<AgentClient, "contextCompaction" | "compactsOnDemand"> = { contextCompaction: "events" },
  options: SetupOptions = {},
) {
  const errors: string[] = [];
  const handoffs: string[] = [];
  const agent: AgentSummary = {
    id: AGENT_ID,
    name: "Reporter",
    title: "Reporter",
    description: "",
    notifications: false,
    provider: options.provider ?? "codex",
    model: "gpt-5.5",
    reasoningEffort: "medium",
    threadId: PUBLIC_THREAD,
    workspacePath: "/workspace",
    preview: "",
    updatedAt: null,
    avatarSeed: "agent",
    avatarHue: null,
    avatarUrl: null,
    roleMode: options.roleMode ?? "reporter",
    ...(options.compaction ? { compaction: options.compaction } : {}),
  };
  const client = new CompactionModeClient(mode, options.answers);
  const providers: ProviderPort = {
    isReady: () => true,
    clientFor: () => client,
    clientForAgent: () => client,
    clientForThread: () => client,
    listModels: () => [],
  };
  const compaction = new ContextCompaction({
    store: { list: () => [agent], database: { activeProviderSession: () => ({ externalSessionId: THREAD_ID }) } },
    providers,
    emitError: (code) => errors.push(code),
    scheduleDrain: () => {},
    rotateSession: (_agentId, _client, _threadId, handoff) => {
      handoffs.push(handoff);
      return Effect.succeed(options.rotated ?? null);
    },
    summarizeHandoff: options.summary ?? (() => Effect.succeed("summary")),
    claudeCompactWindow: () => options.claudeCompactWindow ?? null,
    loadSession: () => Effect.succeed(true),
    rotatesSession: () => true,
    isStopping: () => false,
    cacheExpiryEnabled: () => false,
    ...(options.ledger ? { automaticCompactions: options.ledger } : {}),
    ...(options.reporterChat ? { reporterChat: options.reporterChat } : {}),
  });
  const report = (usedTokens: number, contextWindow = MILLION, threadId = THREAD_ID) => {
    const tokenUsage = { last: { totalTokens: usedTokens }, modelContextWindow: contextWindow };
    compaction.updateBudget(threadId, { tokenUsage }, AGENT_ID);
    compaction.observeUsage(threadId, usedTokens, contextWindow, false, effectiveCompactionShare(contextWindow));
  };
  const compact = (afterTokens: number, { manual = false, contextWindow = MILLION } = {}) => {
    if (!compaction.reserve(AGENT_ID, THREAD_ID, manual)) throw new Error("The budget did not ask for a compaction.");
    compaction.markCompacted(THREAD_ID);
    compaction.finish(AGENT_ID, THREAD_ID, "completed");
    report(afterTokens, contextWindow);
  };
  const pending = (threadId = THREAD_ID) => {
    const reserved = compaction.reserve(AGENT_ID, threadId, false, "probe");
    if (reserved) compaction.dropReservation(AGENT_ID, threadId, "probe");
    return reserved;
  };
  return { compaction, client, errors, handoffs, report, compact, pending };
}

describe("per-bot compaction threshold", () => {
  it("uses the Reporter preset: 180K on a 1M window, 65% of a 200K window", () => {
    expect(effectiveCompactionTokens(MILLION, { mode: "reporter" })).toBe(180_000);
    expect(effectiveCompactionTokens(200_000, { mode: "reporter" })).toBe(130_000);
    expect(effectiveCompactionShare(MILLION, { mode: "reporter" })).toBe(0.18);
  });

  it("uses the Builder preset: 400K on a 1M window, 75% of a 200K window", () => {
    expect(effectiveCompactionTokens(MILLION, { mode: "builder" })).toBe(400_000);
    expect(effectiveCompactionTokens(200_000, { mode: "builder" })).toBe(150_000);
  });

  it("fires for a Reporter at 180K, not at the old 75K or 120K", () => {
    const { report, pending } = setup();
    report(75_000);
    expect(pending()).toBe(false);
    report(120_000);
    expect(pending()).toBe(false);
    report(179_999);
    expect(pending()).toBe(false);
    report(180_000);
    expect(pending()).toBe(true);
  });

  it("fires for a Builder and a Builder+Reporter at 400K on a 1M window", () => {
    for (const roleMode of ["builder", "builder_reporter"] as const) {
      const { report, pending } = setup({ contextCompaction: "events" }, { roleMode });
      report(399_999);
      expect(pending()).toBe(false);
      report(400_000);
      expect(pending()).toBe(true);
    }
  });

  it("honours a custom value and caps it by the model window", () => {
    const { report, pending } = setup(
      { contextCompaction: "events" },
      { compaction: { mode: "custom", tokens: 250_000 } },
    );
    report(249_999);
    expect(pending()).toBe(false);
    report(250_000);
    expect(pending()).toBe(true);
    const small = setup({ contextCompaction: "events" }, { compaction: { mode: "custom", tokens: 250_000 } });
    small.report(180_000, 200_000);
    expect(small.pending()).toBe(true);
  });

  it("lets the app-wide Claude size cap a preset, and lets a custom value win over it", () => {
    const capped = setup(
      { contextCompaction: "native", compactsOnDemand: true },
      { provider: "claude", roleMode: "builder", claudeCompactWindow: 200_000 },
    );
    capped.report(200_000);
    expect(capped.pending()).toBe(true);
    const custom = setup(
      { contextCompaction: "native", compactsOnDemand: true },
      { provider: "claude", compaction: { mode: "custom", tokens: 300_000 }, claudeCompactWindow: 200_000 },
    );
    custom.report(250_000);
    expect(custom.pending()).toBe(false);
    custom.report(300_000);
    expect(custom.pending()).toBe(true);
  });

  it("shows the per-bot threshold on the context meter", () => {
    const { compaction, report } = setup({ contextCompaction: "events" }, { roleMode: "builder" });
    report(100_000);
    expect(compaction.snapshot()[0]?.usage).toMatchObject({ autoCompactAt: 0.4 });
  });
});

describe("ContextCompaction budget", () => {
  it("reads the latest active context, not the cumulative cache totals", () => {
    const { compaction, pending } = setup();
    const tokenUsage = {
      total: { totalTokens: 4_000_000, cachedInputTokens: 3_900_000 },
      last: { totalTokens: 30_000 },
      modelContextWindow: MILLION,
    };
    compaction.updateBudget(THREAD_ID, { tokenUsage }, AGENT_ID);
    expect(pending()).toBe(false);
    expect(compaction.usedPercent(THREAD_ID)).toBe(3);
  });

  it("compacts before the next input when it would reach the threshold", () => {
    const { compaction, report, pending } = setup();
    report(175_000);
    compaction.expectInput(THREAD_ID, 4 * 4_999);
    expect(pending()).toBe(false);
    compaction.expectInput(THREAD_ID, 4 * 5_000);
    expect(pending()).toBe(true);
  });

  it("compacts again before a large input after a compaction that freed space", () => {
    const { compaction, report, compact, pending } = setup();
    report(190_000);
    compact(140_000);
    compaction.expectInput(THREAD_ID, 4 * 1_000);
    expect(pending()).toBe(false);
    compaction.expectInput(THREAD_ID, 4 * 41_000);
    expect(pending()).toBe(true);
  });

  it("does not compact before a small input when compaction frees little", () => {
    const { compaction, report, compact, pending } = setup();
    report(190_000);
    compact(178_000);
    report(198_000);
    compact(178_000);
    compaction.expectInput(THREAD_ID, 4 * 3_000);
    expect(pending()).toBe(false);
  });

  it("compacts on a large-context retry only near the threshold", () => {
    const { compaction, report } = setup();
    report(161_999);
    expect(compaction.retrying(THREAD_ID)).toBe(false);
    report(162_000);
    expect(compaction.retrying(THREAD_ID)).toBe(true);
  });

  it("waits for more growth after two compactions that free little, and then compacts again", () => {
    const { report, compact, pending, errors } = setup();
    report(190_000);
    compact(160_000);
    report(190_000);
    compact(160_000);
    expect(errors).toEqual(["context_compaction_ineffective"]);
    report(204_999);
    expect(pending()).toBe(false);
    report(205_000);
    expect(pending()).toBe(true);
    report(206_000);
    compact(30_000);
    report(180_000);
    expect(pending()).toBe(true);
    expect(errors).toEqual(["context_compaction_ineffective"]);
  });

  it("resets the ineffective count after a real drop", () => {
    const { report, compact, errors } = setup();
    report(190_000);
    compact(160_000);
    report(190_000);
    compact(20_000);
    report(190_000);
    compact(160_000);
    expect(errors).toEqual([]);
  });

  it("measures the result of each compaction and waits for growth before the next one", () => {
    const { report, compact, pending } = setup(
      { contextCompaction: "events" },
      { compaction: { mode: "custom", tokens: 100_000 } },
    );
    report(100_000);
    compact(95_000);
    report(100_000);
    expect(pending()).toBe(false);
    report(105_000);
    expect(pending()).toBe(true);
  });

  it("detects repeated provider compactions with no growth", () => {
    const { compaction, report, compact } = setup();
    report(190_000);
    compact(20_000);
    report(40_000);
    expect(compaction.repeatsCompaction(THREAD_ID)).toBe(false);
    report(190_000);
    compact(20_000);
    report(27_000);
    expect(compaction.repeatsCompaction(THREAD_ID)).toBe(false);
    report(190_000);
    compact(20_000);
    report(27_000);
    expect(compaction.repeatsCompaction(THREAD_ID)).toBe(true);
  });

  it("does not run budget compactions for a native client that cannot compact when asked", () => {
    const { report, pending } = setup({ contextCompaction: "native" });
    report(900_000);
    expect(pending()).toBe(false);
  });

  it("drops a waiting budget compaction after the provider compacted by itself", () => {
    const { compaction, report, pending } = setup({ contextCompaction: "native", compactsOnDemand: true });
    report(190_000);
    compaction.nativeCompacted(THREAD_ID);
    expect(pending()).toBe(false);
    report(30_000);
    expect(pending()).toBe(false);
  });
});

describe("repeatable automatic compaction", () => {
  it("compacts the same chat automatically three times in a row", () => {
    const { compaction, report, compact } = setup();
    for (let round = 1; round <= 3; round++) {
      report(185_000);
      compact(30_000);
      expect(compaction.compactionCount(THREAD_ID)).toBe(round);
    }
    expect(compaction.snapshot()[0]?.usage).toMatchObject({ autoCompactAt: 0.18 });
  });

  it("retries a failed compaction later, with one notice", () => {
    vi.useFakeTimers();
    const { compaction, report, pending, errors } = setup();
    report(190_000);
    expect(compaction.reserve(AGENT_ID, THREAD_ID)).toBe(true);
    compaction.finish(AGENT_ID, THREAD_ID, "failed");
    report(200_000);
    expect(pending()).toBe(false);
    vi.advanceTimersByTime(5 * 60_000);
    report(200_000);
    expect(compaction.reserve(AGENT_ID, THREAD_ID)).toBe(true);
    compaction.finish(AGENT_ID, THREAD_ID, "failed");
    vi.advanceTimersByTime(10 * 60_000);
    report(200_000);
    expect(pending()).toBe(true);
    expect(errors).toEqual(["context_compaction_failed"]);
  });

  it("waits before it compacts again when the provider process ends during a compaction", async () => {
    vi.useFakeTimers();
    const { compaction, client, report, pending, errors } = setup({ contextCompaction: "events" }, { answers: true });
    report(190_000);
    expect(compaction.reserve(AGENT_ID, THREAD_ID)).toBe(true);
    await Effect.runPromise(compaction.request(AGENT_ID, THREAD_ID));
    compaction.clientEnded(client);
    expect(compaction.snapshot()[0]?.compaction?.status).toBe("failed");
    compaction.expectInput(THREAD_ID, 40_000);
    report(190_000);
    expect(pending()).toBe(false);
    expect(errors).toEqual(["context_compaction_failed"]);
    vi.advanceTimersByTime(5 * 60_000);
    report(190_000);
    expect(pending()).toBe(true);
  });

  it("reserves a compaction atomically when two sessions of the same chat ask at once", () => {
    const { compaction, report } = setup({ contextCompaction: "events" }, { reporterChat: () => PUBLIC_THREAD });
    report(190_000, MILLION, "session-a");
    report(190_000, MILLION, "session-b");
    expect(compaction.reserve(AGENT_ID, "session-a")).toBe(true);
    expect(compaction.reserve(AGENT_ID, "session-b")).toBe(false);
    compaction.finish(AGENT_ID, "session-a", "completed");
    expect(compaction.reserve(AGENT_ID, "session-b")).toBe(true);
  });

  it("keeps the record of a completed compaction across a restart and compacts again", async () => {
    const path = await ledgerPath();
    const ledger = new AutoCompactionLedger(path);
    const first = setup({ contextCompaction: "events" }, { ledger });
    first.report(190_000);
    first.compact(20_000);
    await Effect.runPromise(ledger.flush());
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      version: 1,
      chats: [{ chat: `${AGENT_ID}/${PUBLIC_THREAD}`, state: "completed" }],
    });
    const restartedLedger = new AutoCompactionLedger(path);
    await Effect.runPromise(restartedLedger.load());
    const restarted = setup({ contextCompaction: "events" }, { ledger: restartedLedger });
    restarted.report(190_000);
    expect(restarted.pending()).toBe(true);
    await Effect.runPromise(restartedLedger.flush());
  });

  it("clears a compaction that was running when the app quit, so the chat compacts again", async () => {
    const path = await ledgerPath();
    const ledger = new AutoCompactionLedger(path);
    const first = setup({ contextCompaction: "events" }, { ledger });
    first.report(190_000);
    expect(first.compaction.reserve(AGENT_ID, THREAD_ID)).toBe(true);
    first.compaction.dispose();
    await Effect.runPromise(ledger.flush());
    expect(JSON.parse(await readFile(path, "utf8")).chats).toEqual([
      { chat: `${AGENT_ID}/${PUBLIC_THREAD}`, state: "reserved" },
    ]);

    const restartedLedger = new AutoCompactionLedger(path);
    expect(await Effect.runPromise(restartedLedger.load())).toBe(1);
    await Effect.runPromise(restartedLedger.flush());
    expect(JSON.parse(await readFile(path, "utf8")).chats).toEqual([]);
    const restarted = setup({ contextCompaction: "events" }, { ledger: restartedLedger });
    restarted.report(190_000);
    expect(restarted.pending()).toBe(true);
    await Effect.runPromise(restartedLedger.flush());
  });

  it("never compacts an ask_coder Builder session automatically", () => {
    const builder = "builder-session";
    const { compaction, report, pending } = setup(
      { contextCompaction: "events" },
      { reporterChat: (_agentId, threadId) => (threadId === THREAD_ID ? PUBLIC_THREAD : null) },
    );
    report(500_000, MILLION, builder);
    expect(pending(builder)).toBe(false);
    expect(compaction.reserve(AGENT_ID, builder, true, null, "cacheExpiry")).toBe(false);
    report(190_000);
    expect(pending()).toBe(true);
  });
});

describe("handoff compaction", () => {
  it("keeps the old session when the summary fails, and tries again later", async () => {
    vi.useFakeTimers();
    const { compaction, report, errors, handoffs, pending } = setup(
      { contextCompaction: "handoff" },
      { summary: () => Effect.fail({ cause: new Error("The summary has no Active Goal section.") }) },
    );
    report(190_000);
    expect(compaction.reserve(AGENT_ID, THREAD_ID)).toBe(true);
    await Effect.runPromise(compaction.request(AGENT_ID, THREAD_ID));
    expect(handoffs).toEqual([]);
    expect(errors).toEqual(["context_handoff_summary_failed"]);
    report(195_000);
    expect(pending()).toBe(false);
    vi.advanceTimersByTime(5 * 60_000);
    report(195_000);
    expect(pending()).toBe(true);
  });

  it("starts the new session with the checked summary", async () => {
    const { compaction, report, handoffs, errors } = setup(
      { contextCompaction: "handoff" },
      { summary: () => Effect.succeed("checked summary"), rotated: "thread-2" },
    );
    report(190_000);
    expect(compaction.reserve(AGENT_ID, THREAD_ID)).toBe(true);
    await Effect.runPromise(compaction.request(AGENT_ID, THREAD_ID));
    expect(handoffs).toEqual(["checked summary"]);
    expect(errors).toEqual([]);
    expect(compaction.compactionCount("thread-2")).toBe(1);
    expect(compaction.snapshot().map((state) => state.compaction?.status)).not.toContain("failed");
  });
});

describe("compaction deadline", () => {
  const start = async () => {
    vi.useFakeTimers();
    const run = setup({ contextCompaction: "events" }, { answers: true });
    run.report(190_000);
    expect(run.compaction.reserve(AGENT_ID, THREAD_ID)).toBe(true);
    await Effect.runPromise(run.compaction.request(AGENT_ID, THREAD_ID));
    return run;
  };

  it("ends a compaction that gives no answer in two minutes", async () => {
    const { compaction, errors } = await start();
    vi.advanceTimersByTime(119_000);
    expect(compaction.requested(THREAD_ID)).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(errors).toEqual(["context_compaction_timeout"]);
    expect(compaction.requested(THREAD_ID)).toBe(false);
  });

  it("does not count the time that the computer sleeps", async () => {
    const { compaction, errors } = await start();
    vi.advanceTimersByTime(60_000);
    vi.setSystemTime(Date.now() + 8 * 60 * 60_000);
    vi.advanceTimersByTime(59_000);
    expect(errors).toEqual([]);
    expect(compaction.requested(THREAD_ID)).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(errors).toEqual(["context_compaction_timeout"]);
  });
});

describe("context rotation gate", () => {
  it("advises a checkpoint above 60% of the threshold and a new chat above 90%", () => {
    expect(contextReviewTokens(180_000)).toBe(108_000);
    expect(contextRotationTokens(180_000)).toBe(162_000);
    expect(contextRotationAdvice({ usedTokens: 108_000, compactionTokens: 180_000, compactions: 0 })).toEqual({
      kind: "none",
    });
    expect(contextRotationAdvice({ usedTokens: 108_001, compactionTokens: 180_000, compactions: 0 })).toMatchObject({
      kind: "review",
    });
    expect(contextRotationAdvice({ usedTokens: 162_001, compactionTokens: 180_000, compactions: 0 })).toMatchObject({
      kind: "rotate",
      reason: "active-context",
    });
  });

  it("advises a new chat after three compactions, not after one", () => {
    expect(contextRotationAdvice({ usedTokens: 20_000, compactionTokens: 180_000, compactions: 1 })).toEqual({
      kind: "none",
    });
    expect(contextRotationAdvice({ usedTokens: 20_000, compactionTokens: 180_000, compactions: 3 })).toMatchObject({
      kind: "rotate",
      reason: "compacted",
      compactions: 3,
    });
  });

  it("warns once for a checkpoint and once more when a new task resumes a large session", () => {
    const { compaction, report, errors } = setup({ contextCompaction: "native" });
    report(60_000);
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toEqual({ kind: "none" });
    report(120_000);
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toMatchObject({ kind: "review" });
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toMatchObject({ kind: "review" });
    report(170_000);
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toMatchObject({ kind: "rotate", reason: "active-context" });
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toMatchObject({ kind: "rotate" });
    expect(errors).toEqual(["context_review_recommended", "context_rotation_recommended"]);
  });

  it("counts a provider compaction once and clears the rotation state with the thread", () => {
    const { compaction, report } = setup({ contextCompaction: "native", compactsOnDemand: true });
    report(30_000);
    compaction.observeCompaction(THREAD_ID, "running", "none");
    compaction.observeCompaction(THREAD_ID, "completed", "none");
    compaction.observeCompaction(THREAD_ID, "completed", "none");
    expect(compaction.compactionCount(THREAD_ID)).toBe(1);
    compaction.forgetThread(THREAD_ID);
    expect(compaction.compactionCount(THREAD_ID)).toBe(0);
    expect(compaction.rotationAdvice(THREAD_ID)).toEqual({ kind: "none" });
  });
});
