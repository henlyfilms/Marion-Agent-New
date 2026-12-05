import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentSummary } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentClient } from "../agent-client";
import { AutoCompactionLedger } from "./auto-compaction-ledger";
import {
  CONTEXT_COMPACTION_MAX_TOKENS,
  CONTEXT_REVIEW_ACTIVE_TOKENS,
  CONTEXT_ROTATION_ACTIVE_TOKENS,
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
  readonly contextCompaction: AgentClient["contextCompaction"];
  readonly compactsOnDemand: boolean | undefined;

  constructor(mode: Pick<AgentClient, "contextCompaction" | "compactsOnDemand">) {
    super();
    this.contextCompaction = mode.contextCompaction;
    this.compactsOnDemand = mode.compactsOnDemand;
  }

  start(): void {}
  stop() {
    return Effect.void;
  }
  request() {
    return Effect.die(new Error("The budget rules do not call the provider."));
  }
  notify(): void {}
  respond(): void {}
  respondError(): void {}
}

interface SetupOptions {
  ledger?: AutoCompactionLedger;
  reporterChat?: (agentId: string, threadId: string) => string | null;
}

function setup(
  mode: Pick<AgentClient, "contextCompaction" | "compactsOnDemand"> = { contextCompaction: "events" },
  options: SetupOptions = {},
) {
  const errors: string[] = [];
  const agent: AgentSummary = {
    id: AGENT_ID,
    name: "Reporter",
    title: "Reporter",
    description: "",
    notifications: false,
    provider: "codex",
    model: "gpt-5.5",
    reasoningEffort: "medium",
    threadId: PUBLIC_THREAD,
    workspacePath: "/workspace",
    preview: "",
    updatedAt: null,
    avatarSeed: "agent",
    avatarHue: null,
    avatarUrl: null,
  };
  const client = new CompactionModeClient(mode);
  const providers: ProviderPort = {
    isReady: () => true,
    clientFor: () => client,
    clientForAgent: () => client,
    listModels: () => [],
  };
  const compaction = new ContextCompaction({
    store: { list: () => [agent], database: { activeProviderSession: () => ({ externalSessionId: THREAD_ID }) } },
    providers,
    emitError: (code) => errors.push(code),
    scheduleDrain: () => {},
    rotateSession: () => Effect.succeed(null),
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
    compaction.finish(AGENT_ID, THREAD_ID, "completed");
    report(afterTokens, contextWindow);
  };
  const pending = (threadId = THREAD_ID) => {
    const reserved = compaction.reserve(AGENT_ID, threadId, false, "probe");
    if (reserved) compaction.dropReservation(AGENT_ID, threadId, "probe");
    return reserved;
  };
  return { compaction, errors, report, compact, pending };
}

describe("effective compaction ceiling", () => {
  it("caps a 1M window at 120K tokens and keeps 80% of a small window", () => {
    expect(CONTEXT_COMPACTION_MAX_TOKENS).toBe(120_000);
    expect(effectiveCompactionTokens(MILLION)).toBe(120_000);
    expect(effectiveCompactionShare(MILLION)).toBe(0.12);
    expect(effectiveCompactionTokens(64_000)).toBe(51_200);
    expect(effectiveCompactionShare(64_000)).toBe(0.8);
    expect(effectiveCompactionTokens(150_000)).toBe(120_000);
  });

  it("orders the checkpoint advice, the rotation advice and the ceiling on large and small windows", () => {
    expect(CONTEXT_REVIEW_ACTIVE_TOKENS).toBe(75_000);
    expect(contextReviewTokens(MILLION)).toBe(75_000);
    expect(contextRotationTokens(MILLION)).toBe(100_000);
    expect(effectiveCompactionTokens(MILLION)).toBe(120_000);
    expect(contextReviewTokens(32_000)).toBe(12_800);
    expect(contextRotationTokens(32_000)).toBe(19_200);
    expect(effectiveCompactionTokens(32_000)).toBe(25_600);
    for (const window of [8_000, 32_000, 128_000, 200_000, MILLION]) {
      expect(contextReviewTokens(window)).toBeLessThan(contextRotationTokens(window));
      expect(contextRotationTokens(window)).toBeLessThan(effectiveCompactionTokens(window));
    }
  });
});

describe("ContextCompaction budget", () => {
  it("asks for a compaction when a 1M window reaches 120K tokens, and stays idle below", () => {
    const { report, pending } = setup();
    report(119_999);
    expect(pending()).toBe(false);
    report(120_000);
    expect(pending()).toBe(true);
  });

  it("compacts a 64K window at 80%, not at 120K", () => {
    const { report, pending } = setup();
    report(51_199, 64_000);
    expect(pending()).toBe(false);
    report(51_200, 64_000);
    expect(pending()).toBe(true);
  });

  it("compacts a 32K window at 80% of its live window", () => {
    const { report, pending } = setup();
    report(25_599, 32_000);
    expect(pending()).toBe(false);
    report(25_600, 32_000);
    expect(pending()).toBe(true);
  });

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

  it("compacts before the next input when it would reach 120K tokens on a 1M window", () => {
    const { compaction, report, pending } = setup();
    report(115_000);
    compaction.expectInput(THREAD_ID, 4 * 4_999);
    expect(pending()).toBe(false);
    compaction.expectInput(THREAD_ID, 4 * 5_000);
    expect(pending()).toBe(true);
  });

  it("compacts on a large-context retry relative to the 120K ceiling", () => {
    const { compaction, report } = setup();
    report(74_999);
    expect(compaction.retrying(THREAD_ID)).toBe(false);
    report(75_000);
    expect(compaction.retrying(THREAD_ID)).toBe(true);
  });

  it("counts a compaction that leaves 110K of a 1M window as ineffective", () => {
    const { report, compact, pending, errors } = setup();
    report(130_000);
    compact(110_000);
    report(130_000);
    compact(110_000, { manual: true });
    expect(errors).toEqual(["context_compaction_ineffective"]);
    report(140_000);
    expect(pending()).toBe(false);
  });

  it("resets the ineffective count after a real drop to 20K", () => {
    const { report, compact, errors } = setup();
    report(130_000);
    compact(110_000, { manual: true });
    report(130_000);
    compact(20_000, { manual: true });
    report(130_000);
    compact(110_000, { manual: true });
    expect(errors).toEqual([]);
  });

  it("waits for growth relative to the 120K ceiling after a compaction that did not finish", () => {
    const { compaction, report, pending } = setup();
    report(130_000);
    expect(compaction.reserve(AGENT_ID, THREAD_ID)).toBe(true);
    compaction.finish(AGENT_ID, THREAD_ID, "failed");
    expect(pending()).toBe(false);
    report(137_499);
    expect(pending()).toBe(false);
    report(137_500);
    expect(pending()).toBe(true);
  });

  it("detects repeated provider compactions with growth relative to the 120K ceiling", () => {
    const { compaction, report, compact } = setup();
    report(130_000);
    compact(20_000, { manual: true });
    report(28_000);
    expect(compaction.repeatsCompaction(THREAD_ID)).toBe(false);
    report(130_000);
    compact(20_000, { manual: true });
    report(28_000);
    expect(compaction.repeatsCompaction(THREAD_ID)).toBe(false);

    report(130_000);
    compact(20_000, { manual: true });
    report(27_000);
    expect(compaction.repeatsCompaction(THREAD_ID)).toBe(false);
    report(130_000);
    compact(20_000, { manual: true });
    report(27_000);
    expect(compaction.repeatsCompaction(THREAD_ID)).toBe(true);
  });

  it("runs budget compactions for Claude, which compacts when asked", () => {
    const { report, pending } = setup({ contextCompaction: "native", compactsOnDemand: true });
    report(120_000);
    expect(pending()).toBe(true);
  });

  it("does not run budget compactions for a native client that cannot compact when asked", () => {
    const { report, pending } = setup({ contextCompaction: "native" });
    report(900_000);
    expect(pending()).toBe(false);
  });

  it("drops a waiting budget compaction after the provider compacted by itself", () => {
    const { compaction, report, pending } = setup({ contextCompaction: "native", compactsOnDemand: true });
    report(130_000);
    compaction.nativeCompacted(THREAD_ID);
    expect(pending()).toBe(false);
    report(30_000);
    expect(pending()).toBe(false);
  });
});

describe("one automatic compaction per Reporter chat", () => {
  it("compacts a Reporter chat automatically once, then only when the owner asks", () => {
    const { compaction, report, compact, pending } = setup();
    report(130_000);
    compact(20_000);
    expect(compaction.automaticCompactionUsed(AGENT_ID, THREAD_ID)).toBe(true);
    report(300_000);
    expect(pending()).toBe(false);
    expect(compaction.reserve(AGENT_ID, THREAD_ID, true, null, "cacheExpiry")).toBe(false);
    expect(compaction.reserve(AGENT_ID, THREAD_ID, true)).toBe(true);
  });

  it("drops the automatic compaction mark from the meter after the one compaction, and keeps manual compaction", () => {
    const { compaction, report, compact } = setup();
    report(130_000);
    expect(compaction.snapshot()[0]?.usage).toMatchObject({ autoCompactAt: effectiveCompactionShare(MILLION) });
    expect(compaction.snapshot()[0]?.usage?.autoCompactUsed).toBeUndefined();
    compact(20_000);
    report(40_000);
    expect(compaction.snapshot()[0]?.usage).toMatchObject({ autoCompactAt: null, autoCompactUsed: true });
    expect(compaction.threadSnapshot([{ id: AGENT_ID, threadId: PUBLIC_THREAD }])[0]?.usage).toMatchObject({
      autoCompactAt: null,
      autoCompactUsed: true,
    });
    expect(compaction.reserve(AGENT_ID, THREAD_ID, true)).toBe(true);
  });

  it("does not use the one compaction on a failed or dropped try", () => {
    const { compaction, report, pending } = setup();
    report(130_000);
    expect(compaction.reserve(AGENT_ID, THREAD_ID)).toBe(true);
    compaction.finish(AGENT_ID, THREAD_ID, "failed");
    report(140_000);
    expect(pending()).toBe(true);
    expect(compaction.automaticCompactionUsed(AGENT_ID, THREAD_ID)).toBe(false);
  });

  it("does not count a provider-native compaction as the Marion-managed one", () => {
    const { compaction, report, pending } = setup({ contextCompaction: "native", compactsOnDemand: true });
    report(60_000);
    compaction.observeCompaction(THREAD_ID, "running", "none");
    compaction.observeCompaction(THREAD_ID, "completed", "none");
    expect(compaction.automaticCompactionUsed(AGENT_ID, THREAD_ID)).toBe(false);
    report(130_000);
    expect(pending()).toBe(true);
  });

  it("reserves the one compaction atomically when two sessions of the same chat ask at once", () => {
    const { compaction, report } = setup({ contextCompaction: "events" }, { reporterChat: () => PUBLIC_THREAD });
    report(130_000, MILLION, "session-a");
    report(130_000, MILLION, "session-b");
    expect(compaction.reserve(AGENT_ID, "session-a")).toBe(true);
    expect(compaction.reserve(AGENT_ID, "session-b")).toBe(false);
    compaction.finish(AGENT_ID, "session-a", "failed");
    expect(compaction.reserve(AGENT_ID, "session-b")).toBe(true);
    compaction.finish(AGENT_ID, "session-b", "completed");
    report(150_000, MILLION, "session-a");
    expect(compaction.reserve(AGENT_ID, "session-a")).toBe(false);
  });

  it("keeps the one completed compaction across a restart", async () => {
    const path = await ledgerPath();
    const ledger = new AutoCompactionLedger(path);
    const first = setup({ contextCompaction: "events" }, { ledger });
    first.report(130_000);
    first.compact(20_000);
    await Effect.runPromise(ledger.flush());
    expect(JSON.parse(await readFile(path, "utf8"))).toEqual({
      version: 1,
      chats: [{ chat: `${AGENT_ID}/${PUBLIC_THREAD}`, state: "completed" }],
    });

    const restartedLedger = new AutoCompactionLedger(path);
    await Effect.runPromise(restartedLedger.load());
    const restarted = setup({ contextCompaction: "events" }, { ledger: restartedLedger });
    restarted.report(30_000);
    expect(restarted.compaction.rotationAdvice(THREAD_ID, AGENT_ID)).toMatchObject({
      kind: "rotate",
      reason: "compacted",
    });
    restarted.compaction.guardResume(AGENT_ID, THREAD_ID);
    expect(restarted.errors).toEqual(["context_rotation_recommended"]);
    restarted.report(300_000);
    expect(restarted.pending()).toBe(false);
  });

  it("treats a compaction that was running when the app quit as used after the restart", async () => {
    const path = await ledgerPath();
    const ledger = new AutoCompactionLedger(path);
    const first = setup({ contextCompaction: "events" }, { ledger });
    first.report(130_000);
    expect(first.compaction.reserve(AGENT_ID, THREAD_ID)).toBe(true);
    first.compaction.dispose();
    await Effect.runPromise(ledger.flush());

    const restartedLedger = new AutoCompactionLedger(path);
    await Effect.runPromise(restartedLedger.load());
    const restarted = setup({ contextCompaction: "events" }, { ledger: restartedLedger });
    restarted.report(300_000);
    expect(restarted.pending()).toBe(false);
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
    report(130_000);
    expect(pending()).toBe(true);
  });

  it("finds the Reporter chat of the main session by default and refuses other sessions", () => {
    const { report, pending } = setup();
    report(500_000, MILLION, "builder-session");
    expect(pending("builder-session")).toBe(false);
  });
});

describe("context rotation gate", () => {
  it("rotates above 100K active tokens or 60% of a small window, and after one compaction", () => {
    expect(CONTEXT_ROTATION_ACTIVE_TOKENS).toBe(100_000);
    expect(contextRotationTokens(MILLION)).toBe(100_000);
    expect(contextRotationTokens(128_000)).toBe(76_800);
    expect(contextRotationTokens(0)).toBe(100_000);
    expect(contextRotationAdvice({ usedTokens: 100_001, contextWindow: MILLION, compactions: 0 })).toMatchObject({
      kind: "rotate",
      reason: "active-context",
    });
    expect(contextRotationAdvice({ usedTokens: 76_801, contextWindow: 128_000, compactions: 0 })).toMatchObject({
      reason: "active-context",
    });
    expect(contextRotationAdvice({ usedTokens: 20_000, contextWindow: MILLION, compactions: 1 })).toMatchObject({
      kind: "rotate",
      reason: "compacted",
      compactions: 1,
    });
  });

  it("advises a checkpoint above 75K active tokens or 40% of a small window", () => {
    expect(contextRotationAdvice({ usedTokens: 75_000, contextWindow: MILLION, compactions: 0 })).toEqual({
      kind: "none",
    });
    expect(contextRotationAdvice({ usedTokens: 75_001, contextWindow: MILLION, compactions: 0 })).toMatchObject({
      kind: "review",
    });
    expect(contextRotationAdvice({ usedTokens: 100_000, contextWindow: MILLION, compactions: 0 })).toMatchObject({
      kind: "review",
    });
    expect(contextRotationAdvice({ usedTokens: 12_801, contextWindow: 32_000, compactions: 0 })).toMatchObject({
      kind: "review",
    });
    expect(contextRotationAdvice({ usedTokens: 19_201, contextWindow: 32_000, compactions: 0 })).toMatchObject({
      kind: "rotate",
      reason: "active-context",
    });
  });

  it("warns once for a checkpoint and once more when a new task resumes a session above 100K", () => {
    const { compaction, report, errors } = setup({ contextCompaction: "native" });
    report(60_000);
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toEqual({ kind: "none" });
    report(90_000);
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toMatchObject({ kind: "review" });
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toMatchObject({ kind: "review" });
    report(120_000);
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toMatchObject({ kind: "rotate", reason: "active-context" });
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toMatchObject({ kind: "rotate" });
    expect(errors).toEqual(["context_review_recommended", "context_rotation_recommended"]);
  });

  it("counts one completed compaction, then recommends a fresh chat with a checkpoint", () => {
    const { compaction, report, compact, errors } = setup();
    report(130_000);
    expect(compaction.compactionCount(THREAD_ID)).toBe(0);
    compact(20_000);
    expect(compaction.compactionCount(THREAD_ID)).toBe(1);
    expect(compaction.rotationAdvice(THREAD_ID)).toMatchObject({
      kind: "rotate",
      reason: "compacted",
      usedTokens: 20_000,
    });
    compaction.guardResume(AGENT_ID, THREAD_ID);
    expect(errors).toEqual(["context_rotation_recommended"]);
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
