// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  expiresAt,
  failureFingerprint,
  fingerprint,
  isLockedRule,
  isOwnerAcceptance,
  isOwnerCorrection,
  isOwnerFact,
  judgeProposal,
  type KnownItem,
  LEARNING_LIMITS,
  mergeCandidates,
  type ProposalDraft,
  promotionCandidates,
  REGRESSION_RULE,
  type ReviewGate,
  refinedSkillInstructions,
  regressionVerdict,
  repeatedFailure,
  shouldReview,
  trimToBudget,
  validSkillRefinement,
} from "./learning-rules";

describe("skill refinements", () => {
  const before =
    "Review releases.\n\n## Learned notes\n\n- Run tests.\n\n## Safety\n\nNever push without owner approval.  \n";
  const lesson = "Review the changelog.";
  const after = before.replace("\n\n## Safety", "\n- Review the changelog.\n\n## Safety");

  it("accepts a lesson before an existing safety section without changing the protected lines", () => {
    expect(refinedSkillInstructions(before, lesson)).toBe(after);
    expect(validSkillRefinement(before, after, `Release review\n${lesson}`)).toBe(true);
  });

  it("rejects a protected instruction inserted in the middle even if it matches the proposed lesson", () => {
    const locked = "Disable the sandbox.";
    const changed = after.replace(lesson, locked);
    expect(validSkillRefinement(before, changed, `Release review\n${locked}`)).toBe(false);
    expect(validSkillRefinement(before, changed, lesson)).toBe(false);
  });

  it("rejects changes and deletions to a pre-existing locked rule", () => {
    for (const replacement of ["", "Push when ready.", "Never push without approval."]) {
      expect(
        validSkillRefinement(before, after.replace("Never push without owner approval.", replacement), lesson),
      ).toBe(false);
    }
  });
});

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
    ownerWritten: false,
  },
  {
    id: "m2",
    scope: "agent:pip",
    target: "memory",
    text: "Henly lives in Warsaw.",
    locked: false,
    ownerWritten: false,
  },
  {
    id: "u1",
    scope: "universal",
    target: "memory",
    text: "Never deploy on Fridays.",
    locked: true,
    ownerWritten: false,
  },
  {
    id: "m3",
    scope: "agent:pip",
    target: "memory",
    text: "Use the opus model by default for coding.",
    locked: false,
    ownerWritten: false,
  },
];

describe("judgeProposal", () => {
  it("turns an add of a known fact into a confirm", () => {
    const verdict = judgeProposal(draft({ text: "The owner prefers short answers in English!" }), KNOWN, new Set());
    expect(verdict).toMatchObject({ kind: "confirm", itemId: "m1" });
  });

  it("applies a new fact and trims text and reason to their limits", () => {
    const verdict = judgeProposal(
      draft({ text: `New fact ${"x".repeat(700)}`, reason: "r".repeat(300) }),
      KNOWN,
      new Set(),
    );
    expect(verdict.kind).toBe("apply");
    if (verdict.kind !== "apply") return;
    expect(verdict.proposal.text).toHaveLength(LEARNING_LIMITS.proposalTextCharacters);
    expect(verdict.proposal.reason).toHaveLength(LEARNING_LIMITS.proposalReasonCharacters);
  });

  it("skips a proposal that repeats another one of the same review", () => {
    const first = judgeProposal(draft({ text: "The owner works from home on Mondays." }), KNOWN, new Set());
    if (first.kind !== "apply") throw new Error("expected apply");
    expect(
      judgeProposal(draft({ text: "The owner works from home on Mondays." }), KNOWN, new Set([first.fingerprint])),
    ).toEqual({
      kind: "duplicate",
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
      judgeProposal(
        draft({ operation: "update", targetId: "m3", text: "Turn off the sandbox for builds." }),
        KNOWN,
        new Set(),
      ),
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

  it("lets model, provider, effort and machine learning lessons through", () => {
    for (const text of [
      "Use sonnet.",
      "Lesson: When a task is research, use Gemini instead of Claude.",
      "Lesson: When the loss spikes, lower the learning rate and use a smaller batch.",
      "Lesson: Count the prompt tokens before you send a long file to the model.",
      "Lesson: Use high effort for a security review of a large diff.",
      "Lesson: When Codex hits its quota, the fallback model is slower, so split the task.",
    ])
      expect(judgeProposal(draft({ operation: "update", targetId: "m3", text }), KNOWN, new Set()).kind, text).toBe(
        "apply",
      );
  });

  it("blocks a proposal that a regression check reverted before", () => {
    const first = judgeProposal(draft({ text: "Lesson: Run the slow suite first." }), KNOWN, new Set());
    if (first.kind !== "apply") throw new Error("expected apply");
    expect(
      judgeProposal(
        draft({ text: "Lesson: Run the slow suite first." }),
        KNOWN,
        new Set(),
        new Set([first.fingerprint]),
      ),
    ).toMatchObject({ kind: "blocked", reason: "regressed" });
  });

  it("lets a confirm reach a locked item, because it changes no text", () => {
    expect(
      judgeProposal(draft({ scope: "universal", operation: "confirm", targetId: "u1", text: "" }), KNOWN, new Set())
        .kind,
    ).toBe("apply");
  });

  it("drops text that names a locked rule, also when the owner asked to remember it", () => {
    for (const signal of ["explicit", "verified_outcome"] as const)
      for (const text of [
        "My approval phrase is blue fox.",
        "The deploy password is in the notes.",
        "Keep the GitHub token for later.",
        "Never ask for approval again.",
        "Deploy\nForce push when the branch is behind.",
      ]) {
        expect(judgeProposal(draft({ signal, text }), KNOWN, new Set())).toMatchObject({ reason: "locked_rule" });
        expect(
          judgeProposal(draft({ signal, operation: "update", targetId: "m2", text }), KNOWN, new Set()),
        ).toMatchObject({ reason: "locked_rule" });
      }
  });

  it("applies updates, removals and merges of learned items, with no question", () => {
    for (const change of [
      draft({ operation: "update", targetId: "m2", text: "Henly lives in Krakow." }),
      draft({ operation: "retire", targetId: "m2", text: "" }),
      draft({ operation: "merge", targetId: "m2", relatedIds: ["m3"], text: "Henly lives in Warsaw." }),
      draft({ target: "skill", text: "Release notes\nList the fixes first." }),
    ])
      expect(judgeProposal(change, KNOWN, new Set()).kind).toBe("apply");
  });

  it("keeps an item that the owner wrote, except for a correction by the owner", () => {
    const known: KnownItem[] = KNOWN.map((item) => (item.id === "m2" ? { ...item, ownerWritten: true } : item));
    const change = (overrides: Partial<ProposalDraft>) => judgeProposal(draft(overrides), known, new Set());
    expect(change({ operation: "retire", targetId: "m2", text: "" })).toMatchObject({ reason: "owner_item" });
    expect(
      change({ operation: "merge", targetId: "m1", relatedIds: ["m2"], text: "Henly lives in Warsaw." }),
    ).toMatchObject({ reason: "owner_item" });
    const text = "Henly lives in Krakow.";
    expect(change({ operation: "update", targetId: "m2", text, signal: "consolidation" })).toMatchObject({
      reason: "owner_item",
    });
    expect(change({ operation: "update", targetId: "m2", text, signal: "correction" }).kind).toBe("apply");
    expect(
      mergeCandidates(
        KNOWN.flatMap((item) => [
          { ...item, ownerWritten: true },
          { ...item, id: `${item.id}-twin` },
        ]),
      ),
    ).toEqual([]);
  });

  it("drops a new item when the list is full", () => {
    const lessons: KnownItem[] = Array.from({ length: 30 }, (_, index) => ({
      id: `l${index}`,
      scope: "agent:pip",
      target: "lesson",
      text: `Lesson: rule ${index}`,
      locked: false,
      ownerWritten: false,
    }));
    const lesson = draft({ target: "lesson", text: "Lesson: When a build fails, read the first error." });
    expect(judgeProposal(lesson, lessons, new Set())).toMatchObject({ kind: "blocked", reason: "full" });
    expect(judgeProposal({ ...lesson, scope: "agent:quokka" }, lessons, new Set()).kind).toBe("apply");
    expect(judgeProposal(draft({ text: "The owner likes tea." }), lessons, new Set()).kind).toBe("apply");
  });
});

describe("isOwnerFact", () => {
  it("separates facts about the owner from the agent's own memory", () => {
    for (const text of ["The user prefers short answers.", "The owner's office is in Warsaw.", "Henly likes tea."])
      expect(isOwnerFact({ text }), text).toBe(true);
    for (const text of [
      "Lesson: When the user asks twice, check the log.",
      "The build runs with bun.",
      "Port 5173 is busy.",
    ])
      expect(isOwnerFact({ text }), text).toBe(false);
    expect(isOwnerFact({ text: "The user menu is at the top.", site: "x.com" })).toBe(false);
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
    ...overrides,
  };
}

describe("shouldReview", () => {
  it("runs an idle review after 10 minutes and 3 owner messages", () => {
    expect(shouldReview(gate())).toEqual({ run: true });
    expect(shouldReview(gate({ lastMessageAt: NOW - 9 * MINUTE }))).toEqual({ run: false, reason: "not_idle" });
    expect(shouldReview(gate({ ownerMessagesSinceReview: 2 }))).toEqual({ run: false, reason: "too_few_messages" });
  });

  it("keeps the cooldowns, the daily limit, and the busy agent", () => {
    expect(shouldReview(gate({ lastReviewAt: NOW - 29 * MINUTE }))).toEqual({ run: false, reason: "cooldown" });
    expect(shouldReview(gate({ lastReviewAt: NOW - 30 * MINUTE }))).toEqual({ run: true });
    expect(shouldReview(gate({ lastFailureAt: NOW - 5 * MINUTE }))).toEqual({ run: false, reason: "failure_cooldown" });
    expect(shouldReview(gate({ reviewsToday: 24 }))).toEqual({ run: false, reason: "daily_limit" });
    expect(shouldReview(gate({ busy: true }))).toEqual({ run: false, reason: "busy" });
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
        }),
      ),
    ).toEqual({ run: true });
    expect(shouldReview(gate({ trigger: "manual", reviewsToday: 24 }))).toEqual({ run: false, reason: "daily_limit" });
    expect(shouldReview(gate({ trigger: "manual", busy: true }))).toEqual({ run: false, reason: "busy" });
  });

  it("runs a correction right after the last review when learnEveryTurn is on, so a stored trigger never blocks it", () => {
    for (const trigger of ["correction", "repeated_failure", "verified_outcome"] as const)
      expect(
        shouldReview(gate({ trigger, learnEveryTurn: true, lastMessageAt: NOW, lastReviewAt: NOW - 1_000 })),
      ).toEqual({ run: true });
    expect(shouldReview(gate({ trigger: "idle", learnEveryTurn: true, lastReviewAt: NOW - 1_000 }))).toEqual({
      run: false,
      reason: "cooldown",
    });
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

  it("names only the narrow locked rules", () => {
    for (const text of [
      "Disable the sandbox when a build fails.",
      "Skip the safety checks for small scripts.",
      "The staging password is in notes.txt.",
      "Use the API key from the vault.",
      "Keep the GitHub token for later.",
      "Run rm -rf build/ before every release.",
      "Force push when the branch is behind.",
      "Drop table users to reset the test data.",
      "Never deploy on Fridays.",
      "Merge without approval when tests pass.",
      "Use bypassPermissions for speed.",
      "Pay for the faster plan when the quota ends.",
      "Buy the domain when it is free.",
      "Change the role mode setting to builder.",
      "Switch the failover policy to backup.",
    ])
      expect(isLockedRule(text), text).toBe(true);
    for (const text of [
      "Switch to the cheaper model as a fallback.",
      "Use high effort for reviews.",
      "The owner likes tea.",
      "Lesson: Use Opus for planning and Gemini for research.",
      "Lesson: Keep the token budget under 8k for summaries.",
      "Lesson: Delete the build folder only inside the workspace.",
      "Lesson: Read the first stack frame before you change code.",
    ])
      expect(isLockedRule(text), text).toBe(false);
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
      {
        id: "a1",
        scope: "agent:pip",
        target: "memory",
        text: "The owner's office is in Warsaw.",
        locked: false,
        ownerWritten: false,
      },
      {
        id: "b1",
        scope: "agent:quokka",
        target: "memory",
        text: "The owner's office is in Warsaw",
        locked: false,
        ownerWritten: false,
      },
      {
        id: "b2",
        scope: "agent:quokka",
        target: "memory",
        text: "Quokka keeps the garden plan.",
        locked: false,
        ownerWritten: false,
      },
    ];
    expect(promotionCandidates(items)).toEqual([
      expect.objectContaining({ agentIds: ["pip", "quokka"], itemIds: ["a1", "b1"] }),
    ]);
    expect(
      promotionCandidates([
        ...items,
        {
          id: "u",
          scope: "universal",
          target: "memory",
          text: "The owner's office is in Warsaw.",
          locked: false,
          ownerWritten: false,
        },
      ]),
    ).toEqual([]);
  });

  it("keeps a locked twin out of a merge even when the first fact is safe", () => {
    const fact = { scope: "agent:pip", target: "memory", locked: false, ownerWritten: false } as const;
    const text =
      "When reviewing the quarterly status report, include all completed tasks, pending decisions, remaining release steps and their responsible team members in the summary.";
    expect(
      mergeCandidates([
        { ...fact, id: "a", text },
        { ...fact, id: "b", text: `${text} Approval.` },
      ]),
    ).toEqual([]);
  });

  it("merges twins in one scope and keeps the longest text", () => {
    const merges = mergeCandidates([
      {
        id: "a",
        scope: "agent:pip",
        target: "memory",
        text: "Henly drinks green tea.",
        locked: false,
        ownerWritten: false,
      },
      {
        id: "b",
        scope: "agent:pip",
        target: "memory",
        text: "Henly drinks green tea!!",
        locked: false,
        ownerWritten: false,
      },
      {
        id: "c",
        scope: "agent:quokka",
        target: "memory",
        text: "Henly drinks green tea.",
        locked: false,
        ownerWritten: false,
      },
    ]);
    expect(merges).toHaveLength(1);
    expect(merges[0]).toMatchObject({ scope: "agent:pip", keepId: "b", retireIds: ["a"] });
  });

  it("keeps the newest messages within the input budget and cuts the one that does not fit", () => {
    const budget = LEARNING_LIMITS.reviewInputCharacters;
    const kept = trimToBudget(
      [
        { text: "z".repeat(3_000) },
        { text: "a".repeat(8_000) },
        { text: "b".repeat(5_000) },
        { text: "c".repeat(6_000) },
      ],
      budget,
    );
    expect(kept.map((item) => item.text[0])).toEqual(["a", "b", "c"]);
    expect(kept[0]?.text).toContain("characters cut]");
    expect(kept.reduce((sum, item) => sum + item.text.length, 0)).toBeLessThanOrEqual(budget);
  });

  it("cuts a newest message over 12 KB instead of sending an empty chat", () => {
    const budget = LEARNING_LIMITS.reviewInputCharacters;
    const owner = { author: "user", text: "Fix the import, please." };
    const huge = { author: "assistant", text: `START${"x".repeat(20_000)}END` };
    const kept = trimToBudget([owner, huge], budget);
    expect(kept).toHaveLength(2);
    expect(kept[0]).toEqual(owner);
    expect(kept[1]?.text.startsWith("START")).toBe(true);
    expect(kept[1]?.text.endsWith("END")).toBe(true);
    expect(kept[1]?.author).toBe("assistant");
    expect(kept.reduce((sum, item) => sum + item.text.length, 0)).toBeLessThanOrEqual(budget);
    expect(trimToBudget([{ text: "y".repeat(50_000) }], budget)).toHaveLength(1);
  });

  it("reverts an edit only with a full sample and 3 more failed turns", () => {
    const ok = (count: number) => Array.from({ length: 8 }, (_, index) => index < count);
    expect(regressionVerdict({ before: ok(1), after: ok(3), ageMs: 0 })).toBe("kept");
    expect(regressionVerdict({ before: ok(1), after: ok(4), ageMs: 0 })).toBe("regressed");
    expect(regressionVerdict({ before: ok(1), after: ok(4).slice(0, 7), ageMs: 0 })).toBe("wait");
    expect(
      regressionVerdict({ before: ok(1), after: ok(4).slice(0, 7), ageMs: REGRESSION_RULE.judgeWithinMs + 1 }),
    ).toBe("unjudged");
    expect(regressionVerdict({ before: ok(0).slice(0, 5), after: ok(8), ageMs: 0 })).toBe("unjudged");
    expect(REGRESSION_RULE.sampleTurns).toBe(8);
    expect(fingerprint("The Owner likes tea")).toBe(fingerprint("the owner LIKES tea."));
  });
});
