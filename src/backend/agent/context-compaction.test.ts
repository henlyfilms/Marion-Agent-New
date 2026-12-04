import { EventEmitter } from "node:events";
import type { AgentSummary } from "@marion/contracts/ipc";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";
import type { AgentClient } from "../agent-client";
import {
  CONTEXT_COMPACTION_MAX_TOKENS,
  CONTEXT_ROTATION_ACTIVE_TOKENS,
  ContextCompaction,
  contextRotationAdvice,
  contextRotationTokens,
  effectiveCompactionShare,
  effectiveCompactionTokens,
} from "./context-compaction";
import type { ProviderPort } from "./provider-runtime";

const AGENT_ID = "agent-1";
const THREAD_ID = "thread-1";
const MILLION = 1_000_000;

/** A provider client that only states how it compacts; the budget rules never call it. */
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

function setup(mode: Pick<AgentClient, "contextCompaction" | "compactsOnDemand"> = { contextCompaction: "events" }) {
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
    threadId: "public-thread",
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
  });
  /** Reports usage the way the turn lifecycle does: the budget first, then the meter. */
  const report = (usedTokens: number, contextWindow = MILLION) => {
    const tokenUsage = { last: { totalTokens: usedTokens }, modelContextWindow: contextWindow };
    compaction.updateBudget(THREAD_ID, { tokenUsage }, AGENT_ID);
    compaction.observeUsage(THREAD_ID, usedTokens, contextWindow, false, effectiveCompactionShare(contextWindow));
  };
  /** Runs one budget compaction that ends with the session at `afterTokens`. */
  const compact = (afterTokens: number, contextWindow = MILLION) => {
    if (!compaction.reserve(AGENT_ID, THREAD_ID)) throw new Error("The budget did not ask for a compaction.");
    compaction.finish(AGENT_ID, THREAD_ID, "completed");
    report(afterTokens, contextWindow);
  };
  /** Whether the budget asks for a compaction, without leaving one reserved. */
  const pending = () => {
    const reserved = compaction.reserve(AGENT_ID, THREAD_ID, false, "probe");
    if (reserved) compaction.dropReservation(AGENT_ID, THREAD_ID, "probe");
    return reserved;
  };
  return { compaction, errors, report, compact, pending };
}

describe("effective compaction ceiling", () => {
  it("caps a 1M window at 75K tokens and keeps 80% of a small window", () => {
    expect(CONTEXT_COMPACTION_MAX_TOKENS).toBe(75_000);
    expect(effectiveCompactionTokens(MILLION)).toBe(75_000);
    expect(effectiveCompactionShare(MILLION)).toBe(0.075);
    expect(effectiveCompactionTokens(64_000)).toBe(51_200);
    expect(effectiveCompactionShare(64_000)).toBe(0.8);
    expect(effectiveCompactionTokens(93_750)).toBe(75_000);
  });
});

describe("ContextCompaction budget", () => {
  it("asks for a compaction when a 1M window reaches 75K tokens, and stays idle below", () => {
    const { report, pending } = setup();
    report(74_999);
    expect(pending()).toBe(false);
    report(75_000);
    expect(pending()).toBe(true);
  });

  it("compacts a 64K window at 80%, not at 75K", () => {
    const { report, pending } = setup();
    report(51_199, 64_000);
    expect(pending()).toBe(false);
    report(51_200, 64_000);
    expect(pending()).toBe(true);
  });

  it("compacts before the next input when it would reach 75K tokens on a 1M window", () => {
    const { compaction, report, pending } = setup();
    report(70_000);
    compaction.expectInput(THREAD_ID, 4 * 4_999);
    expect(pending()).toBe(false);
    compaction.expectInput(THREAD_ID, 4 * 5_000);
    expect(pending()).toBe(true);
  });

  it("compacts on a large-context retry relative to the 75K ceiling", () => {
    const { compaction, report } = setup();
    report(46_000);
    expect(compaction.retrying(THREAD_ID)).toBe(false);
    report(46_875);
    expect(compaction.retrying(THREAD_ID)).toBe(true);
  });

  it("counts a compaction that leaves 74K of a 1M window as ineffective", () => {
    const { report, compact, pending, errors } = setup();
    report(80_000);
    compact(74_000);
    report(80_000);
    compact(74_000);
    expect(errors).toEqual(["context_compaction_ineffective"]);
    report(90_000);
    expect(pending()).toBe(false);
  });

  it("resets the ineffective count after a real drop to 20K", () => {
    const { report, compact, pending, errors } = setup();
    report(80_000);
    compact(74_000);
    report(80_000);
    compact(20_000);
    report(80_000);
    compact(74_000);
    expect(errors).toEqual([]);
    report(80_000);
    expect(pending()).toBe(true);
  });

  it("waits for growth relative to the 75K ceiling after a compaction that stays above it", () => {
    const { report, compact, pending } = setup();
    report(80_000);
    compact(78_000);
    expect(pending()).toBe(false);
    report(84_000);
    expect(pending()).toBe(false);
    report(84_688);
    expect(pending()).toBe(true);
  });

  it("detects repeated provider compactions with growth relative to the 75K ceiling", () => {
    const { compaction, report, compact } = setup();
    report(80_000);
    compact(20_000);
    report(25_000);
    expect(compaction.repeatsCompaction(THREAD_ID)).toBe(false);
    report(80_000);
    compact(20_000);
    report(25_000);
    expect(compaction.repeatsCompaction(THREAD_ID)).toBe(false);

    report(80_000);
    compact(20_000);
    report(24_000);
    expect(compaction.repeatsCompaction(THREAD_ID)).toBe(false);
    report(80_000);
    compact(20_000);
    report(24_000);
    expect(compaction.repeatsCompaction(THREAD_ID)).toBe(true);
  });

  it("runs budget compactions for Claude, which compacts when asked", () => {
    const { report, pending } = setup({ contextCompaction: "native", compactsOnDemand: true });
    report(75_000);
    expect(pending()).toBe(true);
  });

  it("does not run budget compactions for a native client that cannot compact when asked", () => {
    const { report, pending } = setup({ contextCompaction: "native" });
    report(900_000);
    expect(pending()).toBe(false);
  });

  it("drops a waiting budget compaction after the provider compacted by itself", () => {
    const { compaction, report, pending } = setup({ contextCompaction: "native", compactsOnDemand: true });
    report(80_000);
    compaction.nativeCompacted(THREAD_ID);
    expect(pending()).toBe(false);
    report(30_000);
    expect(pending()).toBe(false);
  });
});

describe("context rotation gate", () => {
  it("rotates above 100K active tokens or 60% of a small window, and after one compaction", () => {
    expect(CONTEXT_ROTATION_ACTIVE_TOKENS).toBe(100_000);
    expect(contextRotationTokens(MILLION)).toBe(100_000);
    expect(contextRotationTokens(128_000)).toBe(76_800);
    expect(contextRotationTokens(0)).toBe(100_000);
    expect(contextRotationAdvice({ usedTokens: 100_000, contextWindow: MILLION, compactions: 0 })).toEqual({
      kind: "none",
    });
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

  it("warns once when a new task resumes a session above 100K active tokens", () => {
    const { compaction, report, errors } = setup({ contextCompaction: "native" });
    report(90_000);
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toEqual({ kind: "none" });
    report(120_000);
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toMatchObject({ kind: "rotate", reason: "active-context" });
    expect(compaction.guardResume(AGENT_ID, THREAD_ID)).toMatchObject({ kind: "rotate" });
    expect(errors).toEqual(["context_rotation_recommended"]);
  });

  it("counts one completed compaction, then recommends a fresh chat with a checkpoint", () => {
    const { compaction, report, compact, errors } = setup();
    report(80_000);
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
