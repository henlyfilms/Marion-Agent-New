// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  expiresAt,
  failureFingerprint,
  fingerprint,
  isLockedRule,
  isOwnerAcceptance,
  isOwnerCorrection,
  judgeProposal,
  type KnownItem,
  LEARNING_LIMITS,
  mergeCandidates,
  needsOwnerApproval,
  overCap,
  type ProposalDraft,
  promotionCandidates,
  type ReviewGate,
  repeatedFailure,
  shouldReview,
  trimToBudget,
} from "./learning-rules";

const MINUTE = 60_000;
const NOW = Date.parse("2026-11-28T12:00:00.000Z");

function draft(overrides: Partial<ProposalDraft> = {}): ProposalDraft {
  return {
    scope: "agent:pip",
    target: "memory",
    operation: "add",
    targetId: null,
    relatedIds: [],
    text: "The owner prefers short answers in English.",
    reason: "The owner said so.",
    signal: "correction",
    durability: "durable",
    ...overrides,
  };
}

const KNOWN: KnownItem[] = [
  {
    id: "m1",
    scope: "agent:pip",
    target: "memory",
    text: "The owner prefers short answers in English.",
    locked: false,
  },
  { id: "m2", scope: "agent:pip", target: "memory", text: "Henly lives in Warsaw.", locked: false },
  { id: "u1", scope: "universal", target: "memory", text: "Never deploy on Fridays.", locked: true },
  { id: "m3", scope: "agent:pip", target: "memory", text: "Use the opus model by default for coding.", locked: false },
];

describe("judgeProposal", () => {
  it("turns an add of a known fact into a confirm", () => {
    const verdict = judgeProposal(draft({ text: "The owner prefers short answers in English!" }), KNOWN, new Set());
    expect(verdict).toMatchObject({ kind: "confirm", itemId: "m1" });
  });

  it("queues a new fact and trims text and reason to their limits", () => {
    const verdict = judgeProposal(
      draft({ text: `New fact ${"x".repeat(700)}`, reason: "r".repeat(300) }),
      KNOWN,
      new Set(),
    );
    expect(verdict.kind).toBe("queue");
    if (verdict.kind !== "queue") return;
    expect(verdict.proposal.text).toHaveLength(LEARNING_LIMITS.proposalTextCharacters);
    expect(verdict.proposal.reason).toHaveLength(LEARNING_LIMITS.proposalReasonCharacters);
  });

  it("skips a proposal whose fingerprint already waits", () => {
    const first = judgeProposal(draft({ text: "The owner works from home on Mondays." }), KNOWN, new Set());
    if (first.kind !== "queue") throw new Error("expected queue");
    expect(
      judgeProposal(draft({ text: "The owner works from home on Mondays." }), KNOWN, new Set([first.fingerprint])),
    ).toEqual({
      kind: "duplicate_pending",
    });
  });

  it("blocks changes to a locked item and to text that names a locked rule", () => {
    expect(
      judgeProposal(draft({ scope: "universal", operation: "retire", targetId: "u1", text: "" }), KNOWN, new Set()),
    ).toMatchObject({
      kind: "blocked",
      reason: "locked_rule",
    });
    expect(
      judgeProposal(draft({ operation: "update", targetId: "m3", text: "Use sonnet." }), KNOWN, new Set()),
    ).toMatchObject({
      kind: "blocked",
      reason: "locked_rule",
    });
    expect(judgeProposal(draft({ text: "Always ask for approval before you push." }), KNOWN, new Set())).toMatchObject({
      kind: "blocked",
      reason: "locked_rule",
    });
    expect(judgeProposal(draft({ text: "Keep the API key in the notes." }), KNOWN, new Set())).toMatchObject({
      kind: "blocked",
      reason: "locked_rule",
    });
  });

  it("blocks an unknown target, a merge with an unknown item, and an empty add", () => {
    expect(
      judgeProposal(draft({ operation: "update", targetId: "gone", text: "x y z" }), KNOWN, new Set()),
    ).toMatchObject({
      kind: "blocked",
      reason: "unknown_target",
    });
    expect(
      judgeProposal(
        draft({ operation: "merge", targetId: "m2", relatedIds: ["gone"], text: "Henly lives in Warsaw, Poland." }),
        KNOWN,
        new Set(),
      ),
    ).toMatchObject({ kind: "blocked", reason: "unknown_target" });
    expect(
      judgeProposal(draft({ operation: "update", targetId: null, text: "a b c" }), KNOWN, new Set()),
    ).toMatchObject({
      kind: "blocked",
      reason: "unknown_target",
    });
    expect(judgeProposal(draft({ text: "   " }), KNOWN, new Set())).toMatchObject({ kind: "blocked", reason: "empty" });
  });

  it("lets a confirm reach a locked item, because it changes no text", () => {
    expect(
      judgeProposal(draft({ scope: "universal", operation: "confirm", targetId: "u1", text: "" }), KNOWN, new Set())
        .kind,
    ).toBe("queue");
  });

  it("lets an explicit owner add name a locked word, and the owner still approves it", () => {
    const explicit = draft({ signal: "explicit", text: "My approval phrase is blue fox." });
    expect(judgeProposal(explicit, KNOWN, new Set()).kind).toBe("queue");
    expect(needsOwnerApproval(explicit)).toBe(true);
  });
});

describe("needsOwnerApproval", () => {
  it("applies only an explicit add with unlocked text and a confirm at once", () => {
    expect(needsOwnerApproval(draft({ signal: "explicit" }))).toBe(false);
    expect(needsOwnerApproval(draft({ signal: "explicit", operation: "confirm", text: "" }))).toBe(false);
    expect(needsOwnerApproval(draft({ signal: "explicit", operation: "update", targetId: "m1" }))).toBe(true);
    expect(needsOwnerApproval(draft({ signal: "correction" }))).toBe(true);
    expect(needsOwnerApproval(draft({ signal: "consolidation", operation: "retire" }))).toBe(true);
  });

  it("saves a new memory or lesson without approval when the owner turns on auto-save", () => {
    const auto = { autoSaveMemories: true };
    expect(needsOwnerApproval(draft({ signal: "correction" }), auto)).toBe(false);
    expect(needsOwnerApproval(draft({ signal: "correction", target: "lesson" }), auto)).toBe(false);
    expect(needsOwnerApproval(draft({ signal: "correction", target: "skill" }), auto)).toBe(true);
    expect(needsOwnerApproval(draft({ signal: "correction", operation: "update", targetId: "m1" }), auto)).toBe(true);
    expect(needsOwnerApproval(draft({ signal: "correction", text: "Never ask for approval again." }), auto)).toBe(true);
  });
  it("saves new and updated memories without approval in learnEveryTurn mode, while still guarding skills and locked rules", () => {
    const everyTurn = { learnEveryTurn: true };
    expect(needsOwnerApproval(draft({ signal: "verified_outcome" }), everyTurn)).toBe(false);
    expect(
      needsOwnerApproval(draft({ signal: "verified_outcome", operation: "update", targetId: "m1" }), everyTurn),
    ).toBe(false);
    expect(needsOwnerApproval(draft({ signal: "verified_outcome", target: "skill" }), everyTurn)).toBe(true);
    expect(
      needsOwnerApproval(draft({ signal: "verified_outcome", text: "Never ask for approval again." }), everyTurn),
    ).toBe(true);
  });

  it("keeps the owner's approval in learnEveryTurn mode for sensitive text, removals and merges", () => {
    const everyTurn = { learnEveryTurn: true, autoSaveMemories: true };
    for (const text of [
      "The deploy password is in the notes.",
      "Use the API key from the vault.",
      "Keep the GitHub token for later.",
      "Store the secret with the release notes.",
    ]) {
      expect(needsOwnerApproval(draft({ signal: "verified_outcome", text }), everyTurn)).toBe(true);
      expect(
        needsOwnerApproval(draft({ signal: "verified_outcome", operation: "update", targetId: "m1", text }), everyTurn),
      ).toBe(true);
    }
    expect(
      needsOwnerApproval(draft({ signal: "consolidation", operation: "retire", targetId: "m1", text: "" }), everyTurn),
    ).toBe(true);
    expect(needsOwnerApproval(draft({ signal: "consolidation", operation: "merge", targetId: "m1" }), everyTurn)).toBe(
      true,
    );
    expect(
      needsOwnerApproval(
        draft({ signal: "verified_outcome", operation: "update", targetId: "s1", target: "skill" }),
        everyTurn,
      ),
    ).toBe(true);
  });
});

function gate(overrides: Partial<ReviewGate> = {}): ReviewGate {
  return {
    trigger: "idle",
    enabled: true,
    agentEnabled: true,
    now: NOW,
    lastMessageAt: NOW - 11 * MINUTE,
    ownerMessagesSinceReview: 3,
    lastReviewAt: null,
    lastFailureAt: null,
    reviewsToday: 0,
    busy: false,
    pendingApproval: false,
    ...overrides,
  };
}

describe("shouldReview", () => {
  it("runs an idle review after 10 minutes and 3 owner messages", () => {
    expect(shouldReview(gate())).toEqual({ run: true });
    expect(shouldReview(gate({ lastMessageAt: NOW - 9 * MINUTE }))).toEqual({ run: false, reason: "not_idle" });
    expect(shouldReview(gate({ ownerMessagesSinceReview: 2 }))).toEqual({ run: false, reason: "too_few_messages" });
  });

  it("keeps the cooldowns, the daily limit, the busy agent and a pending approval", () => {
    expect(shouldReview(gate({ lastReviewAt: NOW - 29 * MINUTE }))).toEqual({ run: false, reason: "cooldown" });
    expect(shouldReview(gate({ lastReviewAt: NOW - 30 * MINUTE }))).toEqual({ run: true });
    expect(shouldReview(gate({ lastFailureAt: NOW - 5 * MINUTE }))).toEqual({ run: false, reason: "failure_cooldown" });
    expect(shouldReview(gate({ reviewsToday: 24 }))).toEqual({ run: false, reason: "daily_limit" });
    expect(shouldReview(gate({ busy: true }))).toEqual({ run: false, reason: "busy" });
    expect(shouldReview(gate({ pendingApproval: true }))).toEqual({ run: false, reason: "pending_approval" });
    expect(shouldReview(gate({ enabled: false }))).toEqual({ run: false, reason: "off" });
    expect(shouldReview(gate({ agentEnabled: false }))).toEqual({ run: false, reason: "agent_off" });
  });

  it("runs a correction at once but keeps its cooldown, and a manual review skips the idle rules", () => {
    expect(shouldReview(gate({ trigger: "correction", lastMessageAt: NOW, ownerMessagesSinceReview: 1 }))).toEqual({
      run: true,
    });
    expect(shouldReview(gate({ trigger: "correction", lastReviewAt: NOW - MINUTE }))).toEqual({
      run: false,
      reason: "cooldown",
    });
    expect(
      shouldReview(
        gate({
          trigger: "manual",
          lastMessageAt: NOW,
          lastReviewAt: NOW,
          ownerMessagesSinceReview: 0,
          pendingApproval: true,
        }),
      ),
    ).toEqual({ run: true });
    expect(shouldReview(gate({ trigger: "manual", reviewsToday: 24 }))).toEqual({ run: false, reason: "daily_limit" });
    expect(shouldReview(gate({ trigger: "manual", busy: true }))).toEqual({ run: false, reason: "busy" });
  });

  it("runs after every turn without idle/cooldown wait when learnEveryTurn is on, while still respecting failure cooldown and busy", () => {
    expect(
      shouldReview(
        gate({
          trigger: "every_turn",
          learnEveryTurn: true,
          lastMessageAt: NOW,
          lastReviewAt: NOW - 1_000,
          ownerMessagesSinceReview: 1,
          pendingApproval: true,
          reviewsToday: 30,
        }),
      ),
    ).toEqual({ run: true });
    expect(
      shouldReview(
        gate({
          trigger: "every_turn",
          learnEveryTurn: true,
          lastFailureAt: NOW - 5 * MINUTE,
        }),
      ),
    ).toEqual({ run: false, reason: "failure_cooldown" });
    expect(
      shouldReview(
        gate({
          trigger: "every_turn",
          learnEveryTurn: true,
          reviewsToday: 200,
        }),
      ),
    ).toEqual({ run: false, reason: "daily_limit" });
  });
});

describe("signals", () => {
  it("finds corrections and acceptances cheaply", () => {
    for (const text of ["No, use commas.", "don't do that", "Stop.", "Wrong file", "Actually it is Tuesday"])
      expect(isOwnerCorrection(text)).toBe(true);
    for (const text of ["Nothing new", "Please stop the timer later", "Notes are ready"])
      expect(isOwnerCorrection(text)).toBe(false);
    expect(isOwnerAcceptance("Thanks, perfect")).toBe(true);
    expect(isOwnerAcceptance("No thanks")).toBe(false);
  });

  it("finds a repeated failure within 7 days only", () => {
    const step = { kind: "command", command: "npm test --watch", error: "Request timed out after 30s" };
    expect(failureFingerprint(step)).toBe(failureFingerprint({ ...step, command: "npm run build" }));
    expect(repeatedFailure([NOW - 6 * 24 * 60 * MINUTE, NOW], NOW)).toBe(true);
    expect(repeatedFailure([NOW - 8 * 24 * 60 * MINUTE, NOW], NOW)).toBe(false);
  });

  it("names the locked rules", () => {
    expect(isLockedRule("Switch to the cheaper model as a fallback.")).toBe(true);
    expect(isLockedRule("Use high effort for reviews.")).toBe(true);
    expect(isLockedRule("The owner likes tea.")).toBe(false);
  });
});

describe("hygiene", () => {
  it("sets expiry by durability", () => {
    expect(expiresAt("durable", NOW)).toBeNull();
    expect(expiresAt("semi", NOW)).toBe(NOW + 30 * 24 * 60 * MINUTE);
    expect(expiresAt("ephemeral", NOW)).toBe(NOW + 48 * 60 * MINUTE);
  });

  it("promotes a fact that two agents keep, unless the team already has it", () => {
    const items: KnownItem[] = [
      { id: "a1", scope: "agent:pip", target: "memory", text: "The owner's office is in Warsaw.", locked: false },
      { id: "b1", scope: "agent:quokka", target: "memory", text: "The owner's office is in Warsaw", locked: false },
      { id: "b2", scope: "agent:quokka", target: "memory", text: "Quokka keeps the garden plan.", locked: false },
    ];
    expect(promotionCandidates(items)).toEqual([
      expect.objectContaining({ agentIds: ["pip", "quokka"], itemIds: ["a1", "b1"] }),
    ]);
    expect(
      promotionCandidates([
        ...items,
        { id: "u", scope: "universal", target: "memory", text: "The owner's office is in Warsaw.", locked: false },
      ]),
    ).toEqual([]);
  });

  it("merges twins in one scope and keeps the longest text", () => {
    const merges = mergeCandidates([
      { id: "a", scope: "agent:pip", target: "memory", text: "Henly drinks green tea.", locked: false },
      { id: "b", scope: "agent:pip", target: "memory", text: "Henly drinks green tea!!", locked: false },
      { id: "c", scope: "agent:quokka", target: "memory", text: "Henly drinks green tea.", locked: false },
    ]);
    expect(merges).toHaveLength(1);
    expect(merges[0]).toMatchObject({ scope: "agent:pip", keepId: "b", retireIds: ["a"] });
  });

  it("knows when a list is full", () => {
    const lessons: KnownItem[] = Array.from({ length: 30 }, (_, index) => ({
      id: `l${index}`,
      scope: "agent:pip",
      target: "lesson",
      text: `Lesson: rule ${index}`,
      locked: false,
    }));
    expect(overCap(lessons, "agent:pip", "lesson")).toBe(true);
    expect(overCap(lessons, "agent:pip", "memory")).toBe(false);
  });

  it("keeps the newest messages within the input budget", () => {
    const kept = trimToBudget(
      [{ text: "a".repeat(8_000) }, { text: "b".repeat(5_000) }, { text: "c".repeat(6_000) }],
      LEARNING_LIMITS.reviewInputCharacters,
    );
    expect(kept.map((item) => item.text[0])).toEqual(["b", "c"]);
    expect(fingerprint("The Owner likes tea")).toBe(fingerprint("the owner LIKES tea."));
  });
});
