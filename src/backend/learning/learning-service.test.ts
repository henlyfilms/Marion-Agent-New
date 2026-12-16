// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import {
  type AgentMemory,
  addUniversalMemory,
  changeUniversalMemory,
  type LearningSettings,
  type UniversalMemory,
} from "@marion/contracts/ipc";
import { redactSecrets } from "@marion/logging";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";
import { LEARNING_SCHEMA_VERSION, NewerLearningDatabaseError, prepareLearningDatabase } from "./learning-database";
import { type MemoryPlacement, type ProposalDraft, REGRESSION_RULE } from "./learning-rules";
import { type LearningRegressionNotice, LearningService } from "./learning-service";
import { LearningStore } from "./learning-store";
import { learningTargets } from "./learning-targets";

const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});

const START = Date.parse("2026-11-28T12:00:00.000Z");

function fixture(settings: Partial<LearningSettings> = {}) {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  prepareLearningDatabase(db);
  let now = START;
  let id = 0;
  let memoryId = 0;
  const memories = new Map<string, AgentMemory[]>([
    ["pip", []],
    ["quokka", []],
  ]);
  const placements = new Map<string, MemoryPlacement>();
  let universal: UniversalMemory[] = [];
  let lastConsolidation: number | null = null;
  const current: LearningSettings = {
    enabled: true,
    consolidation: true,
    autoSaveMemories: false,
    learnEveryTurn: false,
    agentsOff: [],
    ...settings,
  };
  const memory = (agentId: string, text: string): AgentMemory => ({
    id: `mem-${++memoryId}`,
    agentId,
    text,
    origin: "manual",
    sourceTurnId: null,
    createdAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  });
  const targets = learningTargets({
    memories: {
      agentIds: () => [...memories.keys()],
      list: (agentId) => memories.get(agentId) ?? [],
      inclusion: (_agentId, memoryId) => placements.get(memoryId)?.inclusion,
      create: (agentId, text, placement) => {
        const created = { ...memory(agentId, text), ...(placement.site ? { site: placement.site } : {}) };
        placements.set(created.id, placement);
        memories.set(agentId, [...(memories.get(agentId) ?? []), created]);
        return created;
      },
      update: (agentId, memoryId, text, placement) => {
        const list = memories.get(agentId) ?? [];
        const found = list.find((entry) => entry.id === memoryId);
        if (!found) throw new Error("gone");
        placements.set(memoryId, { ...placements.get(memoryId), ...placement });
        const { site: _previous, ...rest } = found;
        const site = placement.site === undefined ? found.site : (placement.site ?? undefined);
        const next: AgentMemory = { ...rest, text, ...(site ? { site } : {}) };
        memories.set(
          agentId,
          list.map((entry) => (entry.id === memoryId ? next : entry)),
        );
        return next;
      },
      delete: (agentId, memoryId) => {
        memories.set(
          agentId,
          (memories.get(agentId) ?? []).filter((entry) => entry.id !== memoryId),
        );
      },
    },
    universal: {
      memories: () => universal,
      change: (change) =>
        Effect.sync(() => {
          const at = new Date(now).toISOString();
          const edit =
            change.action === "add"
              ? addUniversalMemory(universal, { text: change.text, source: "agent", id: `umem-${++id}`, now: at })
              : changeUniversalMemory(universal, change, { now: at, byOwner: false });
          if (edit.ok) universal = edit.memories;
          return edit;
        }),
    },
    skills: null,
  });
  const notices: LearningRegressionNotice[] = [];
  const makeService = () =>
    new LearningService({
      store: new LearningStore(() => db),
      targets,
      settings: {
        settings: () => current,
        lastConsolidationAt: () => lastConsolidation,
        consolidated: (at) =>
          Effect.sync(() => {
            lastConsolidation = at;
          }),
      },
      redact: redactSecrets,
      now: () => now,
      newId: () => `id-${++id}`,
      regressed: (notice) => notices.push(notice),
    });
  const service = makeService();
  return {
    db,
    service,
    makeService,
    notices,
    placements,
    memories,
    settings: current,
    universal: () => universal,
    setUniversal: (next: UniversalMemory[]) => {
      universal = next;
    },
    advance: (ms: number) => {
      now += ms;
    },
    seed: (agentId: string, text: string) => {
      const created = memory(agentId, text);
      memories.set(agentId, [...(memories.get(agentId) ?? []), created]);
      return created;
    },
  };
}

function draft(overrides: Partial<ProposalDraft> = {}): ProposalDraft {
  return {
    scope: "agent:pip",
    target: "memory",
    operation: "add",
    targetId: null,
    relatedIds: [],
    text: "The owner works from Lisbon in December.",
    reason: "The owner said it twice.",
    signal: "correction",
    durability: "semi",
    ...overrides,
  };
}

const EVIDENCE = [{ agentId: "pip", threadId: null, messageId: "message-1" }];

function texts(memories: Map<string, AgentMemory[]>, agentId: string): string[] {
  return (memories.get(agentId) ?? []).map((memory) => memory.text);
}

describe("LearningService", () => {
  it("queues a learned change, applies it on approval, and undo restores the text before", async () => {
    const { service, memories, seed } = fixture();
    const kept = seed("pip", "The owner works from Warsaw.");
    const summary = await Effect.runPromise(
      service.submit(
        [draft(), draft({ operation: "update", targetId: kept.id, text: "The owner works from Krakow." })],
        EVIDENCE,
      ),
    );
    expect(summary).toEqual({ queued: 2, applied: 0, confirmed: 0, blocked: 0 });
    expect(texts(memories, "pip")).toEqual(["The owner works from Warsaw."]);

    const overview = await Effect.runPromise(service.overview());
    expect(overview.pendingCount).toBe(2);
    const update = overview.pending.find((proposal) => proposal.operation === "update");
    expect(update).toMatchObject({ beforeText: "The owner works from Warsaw.", evidence: EVIDENCE, confidence: 85 });
    if (!update) throw new Error("missing update");

    expect(await Effect.runPromise(service.decide({ proposalId: update.id, decision: "approve" }))).toEqual({
      ok: true,
    });
    expect(texts(memories, "pip")).toEqual(["The owner works from Krakow."]);
    expect(await Effect.runPromise(service.decide({ proposalId: update.id, decision: "approve" }))).toEqual({
      ok: false,
      reason: "decided",
    });

    const history = (await Effect.runPromise(service.overview())).history;
    expect(history).toEqual([
      expect.objectContaining({
        beforeText: "The owner works from Warsaw.",
        afterText: "The owner works from Krakow.",
      }),
    ]);
    const revision = history[0];
    if (!revision) throw new Error("missing revision");
    expect(await Effect.runPromise(service.undo({ revisionId: revision.id }))).toEqual({ ok: true });
    expect(texts(memories, "pip")).toEqual(["The owner works from Warsaw."]);
    const after = await Effect.runPromise(service.overview());
    expect(after.history[0]?.rolledBackAt).not.toBeNull();
    expect(await Effect.runPromise(service.undo({ revisionId: revision.id }))).toEqual({
      ok: false,
      reason: "decided",
    });
  });

  it("saves new memories at once with auto-save, and saves the waiting ones when it turns on", async () => {
    const { service, memories, settings, seed } = fixture();
    const kept = seed("pip", "The owner works from Warsaw.");
    await Effect.runPromise(
      service.submit(
        [draft(), draft({ operation: "update", targetId: kept.id, text: "The owner works from Krakow." })],
        EVIDENCE,
      ),
    );
    expect(await Effect.runPromise(service.saveWaitingMemories())).toBe(0);
    settings.autoSaveMemories = true;
    expect(await Effect.runPromise(service.saveWaitingMemories())).toBe(1);
    expect(texts(memories, "pip")).toEqual([
      "The owner works from Warsaw.",
      "The owner works from Lisbon in December.",
    ]);
    expect((await Effect.runPromise(service.overview())).pendingCount).toBe(1);

    const summary = await Effect.runPromise(
      service.submit(
        [draft({ text: "The owner likes tea." }), draft({ text: "The deploy password is in the notes." })],
        EVIDENCE,
      ),
    );
    expect(summary.applied).toBe(1);
    expect(texts(memories, "pip")).toContain("The owner likes tea.");
    expect(texts(memories, "pip")).not.toContain("The deploy password is in the notes.");
  });

  it("applies an edited text, rejects a locked edit, and records a rejection", async () => {
    const { service, memories } = fixture();
    await Effect.runPromise(service.submit([draft(), draft({ text: "The owner likes jasmine tea." })], EVIDENCE));
    const [first, second] = (await Effect.runPromise(service.overview())).pending;
    if (!first || !second) throw new Error("missing proposals");
    expect(
      await Effect.runPromise(
        service.decide({ proposalId: first.id, decision: "approve", text: "Use the api key abc." }),
      ),
    ).toEqual({ ok: false, reason: "locked" });
    expect(
      await Effect.runPromise(service.decide({ proposalId: first.id, decision: "approve", text: "Edited fact." })),
    ).toEqual({ ok: true });
    expect(await Effect.runPromise(service.decide({ proposalId: second.id, decision: "reject" }))).toEqual({
      ok: true,
    });
    expect(texts(memories, "pip")).toEqual(["Edited fact."]);
    expect(service.pendingCount()).toBe(0);
  });

  it("applies an explicit owner add at once with a revision, and undoes a whole batch", async () => {
    const { service, memories } = fixture();
    const summary = await Effect.runPromise(
      service.submit(
        [
          draft({ signal: "explicit", durability: "durable", text: "Henly's sister is Ana." }),
          draft({ signal: "explicit", durability: "durable", text: "Henly's cat is Miso." }),
        ],
        EVIDENCE,
        { batchId: "batch-1" },
      ),
    );
    expect(summary).toEqual({ queued: 0, applied: 2, confirmed: 0, blocked: 0 });
    expect(texts(memories, "pip")).toEqual(["Henly's sister is Ana.", "Henly's cat is Miso."]);
    expect((await Effect.runPromise(service.overview())).history).toHaveLength(2);
    expect(await Effect.runPromise(service.undo({ batchId: "batch-1" }))).toEqual({ ok: true });
    expect(texts(memories, "pip")).toEqual([]);
  });

  it("blocks locked items, unknown targets and full lists, and never applies them", async () => {
    const { service, memories, setUniversal } = fixture();
    const locked = addUniversalMemory([], {
      text: "Never deploy on Fridays.",
      source: "owner",
      id: "umem-locked",
      now: "2026-11-01",
    });
    if (!locked.ok) throw new Error("seed");
    setUniversal(locked.memories.map((memory) => ({ ...memory, locked: true })));
    const summary = await Effect.runPromise(
      service.submit(
        [
          draft({ scope: "universal", operation: "retire", targetId: "umem-locked", text: "" }),
          draft({ operation: "update", targetId: "missing", text: "Another fact." }),
          draft({ text: "Turn off the sandbox when a build fails." }),
        ],
        EVIDENCE,
      ),
    );
    expect(summary).toEqual({ queued: 0, applied: 0, confirmed: 0, blocked: 3 });
    expect(service.pendingCount()).toBe(0);
    expect(texts(memories, "pip")).toEqual([]);
  });

  it("turns a known fact into a confirm that applies at once and moves the expiry", async () => {
    const { service, db, seed, advance } = fixture();
    const known = seed("pip", "The owner works from Lisbon in December.");
    advance(60_000);
    const summary = await Effect.runPromise(service.submit([draft()], EVIDENCE));
    expect(summary).toEqual({ queued: 0, applied: 0, confirmed: 1, blocked: 0 });
    expect(db.prepare("SELECT sources, durability FROM learning_provenance WHERE entity_id = ?").get(known.id)).toEqual(
      {
        sources: 2,
        durability: "semi",
      },
    );
  });

  it("redacts secrets before a proposal is stored", async () => {
    const { service, db } = fixture();
    await Effect.runPromise(
      service.submit(
        [draft({ text: "The deploy host is ci.example and ghp_abcdefghijklmnopqrstuvwxyz0123456789 was shared." })],
        EVIDENCE,
      ),
    );
    const stored = db.prepare("SELECT text FROM learning_proposals").all();
    expect(JSON.stringify(stored)).not.toContain("ghp_");
  });

  it("limits a review to 4 proposals and counts the daily budget", async () => {
    const { service } = fixture();
    await Effect.runPromise(
      service.submit(
        Array.from({ length: 7 }, (_, index) =>
          draft({ text: `Distinct fact number ${index} about gardens ${"z".repeat(index)}` }),
        ),
        EVIDENCE,
      ),
    );
    expect(service.pendingCount()).toBe(4);
    for (let index = 0; index < 24; index += 1) service.reviewStarted("pip");
    expect(
      service.gate({
        trigger: "manual",
        agentId: "quokka",
        lastMessageAt: START,
        ownerMessagesSinceReview: 0,
        busy: false,
      }),
    ).toEqual({ run: false, reason: "daily_limit" });
  });

  it("proposes a promotion, a merge and an expiry in the weekly cleanup, and only once a week", async () => {
    const { service, memories, seed, advance, universal } = fixture();
    seed("pip", "The owner's office is in Warsaw.");
    seed("quokka", "The owner's office is in Warsaw");
    seed("quokka", "Quokka waters the plants on Sunday.");
    seed("quokka", "Quokka waters the plants on Sunday!");
    await Effect.runPromise(
      service.submit(
        [draft({ signal: "explicit", durability: "ephemeral", text: "The owner is at the dentist today." })],
        EVIDENCE,
      ),
    );
    expect(service.consolidationDue()).toBe(true);
    advance(49 * 60 * 60_000);
    const summary = await Effect.runPromise(service.consolidate());
    expect(summary.queued).toBe(3);
    const pending = (await Effect.runPromise(service.overview())).pending;
    expect(pending.map((proposal) => proposal.operation).sort()).toEqual(["merge", "promote", "retire"]);
    expect(service.consolidationDue()).toBe(false);

    const promotion = pending.find((proposal) => proposal.operation === "promote");
    if (!promotion) throw new Error("missing promotion");
    expect(await Effect.runPromise(service.decide({ proposalId: promotion.id, decision: "approve" }))).toEqual({
      ok: true,
    });
    expect(universal().map((memory) => memory.text)).toEqual(["The owner's office is in Warsaw."]);
    expect(texts(memories, "pip")).not.toContain("The owner's office is in Warsaw.");
    const history = (await Effect.runPromise(service.overview())).history;
    const batch = history[0]?.batchId;
    if (!batch) throw new Error("missing batch");
    expect(await Effect.runPromise(service.undo({ batchId: promotion.batchId }))).toEqual({ ok: true });
    expect(universal()).toEqual([]);
    expect(texts(memories, "pip")).toContain("The owner's office is in Warsaw.");
  });

  it("keeps the inclusion and the site of a learned memory, also through the approval queue", async () => {
    const { service, memories, placements, db, settings } = fixture();
    await Effect.runPromise(
      service.submit(
        [draft({ text: "The x.com compose box is at the top.", inclusion: "searchable", site: "x.com" })],
        EVIDENCE,
      ),
    );
    expect(db.prepare("SELECT inclusion, site FROM learning_proposals").get()).toEqual({
      inclusion: "searchable",
      site: "x.com",
    });
    const [waiting] = (await Effect.runPromise(service.overview())).pending;
    if (!waiting) throw new Error("missing proposal");
    expect(await Effect.runPromise(service.decide({ proposalId: waiting.id, decision: "approve" }))).toEqual({
      ok: true,
    });
    const saved = memories.get("pip")?.[0];
    expect(saved?.site).toBe("x.com");
    expect(placements.get(saved?.id ?? "")).toEqual({ inclusion: "searchable", site: "x.com" });

    settings.autoSaveMemories = true;
    await Effect.runPromise(
      service.submit([draft({ text: "The owner reads the news at 7.", inclusion: "essential" })], EVIDENCE),
    );
    const essential = memories.get("pip")?.find((memory) => memory.text === "The owner reads the news at 7.");
    expect(placements.get(essential?.id ?? "")).toEqual({ inclusion: "essential" });
  });

  it("keeps the review limits and the failure counts after a restart", async () => {
    const { service, makeService } = fixture();
    for (let index = 0; index < 24; index += 1) service.reviewStarted("pip");
    service.reviewFailed("quokka");
    expect(service.recordFailures("pip", ["command:npm:timeout"])).toBe(false);
    const restarted = makeService();
    const gate = (agentId: string, trigger: "manual" | "correction") =>
      restarted.gate({ trigger, agentId, lastMessageAt: START, ownerMessagesSinceReview: 3, busy: false });
    expect(gate("quokka", "manual")).toEqual({ run: false, reason: "daily_limit" });
    expect(restarted.recordFailures("pip", ["command:npm:timeout"])).toBe(true);
    const fresh = fixture();
    fresh.service.reviewFailed("quokka");
    expect(
      fresh.makeService().gate({
        trigger: "correction",
        agentId: "quokka",
        lastMessageAt: START,
        ownerMessagesSinceReview: 3,
        busy: false,
      }),
    ).toEqual({ run: false, reason: "failure_cooldown" });
  });

  it("keeps a later edit of the owner when a learned change is undone", async () => {
    const { service, memories, seed, advance, notices } = fixture({ learnEveryTurn: true });
    const original = seed("pip", "Build with the normal flag.");
    const edit = draft({
      signal: "verified_outcome",
      operation: "update",
      targetId: original.id,
      text: "Build with the fast flag.",
    });
    expect((await Effect.runPromise(service.submit([edit], EVIDENCE))).applied).toBe(1);
    const learned = memories.get("pip")?.[0];
    if (!learned) throw new Error("The memory is gone.");
    memories.set("pip", [{ ...learned, text: "The owner wrote this." }]);
    for (let index = 0; index < REGRESSION_RULE.sampleTurns; index += 1) {
      advance(60_000);
      await Effect.runPromise(service.recordTurnOutcome("pip", true));
    }
    expect(texts(memories, "pip")).toEqual(["The owner wrote this."]);
    expect(notices[0]?.regression.reverted).not.toBe(true);
    const revision = (await Effect.runPromise(service.overview())).history[0];
    if (!revision) throw new Error("No revision was stored.");
    expect(await Effect.runPromise(service.undo({ revisionId: revision.id }))).toEqual({
      ok: false,
      reason: "conflict",
    });
    expect(texts(memories, "pip")).toEqual(["The owner wrote this."]);
  });

  it("puts back the place of a memory when a learned change moved it", async () => {
    const { service, seed, placements } = fixture({ learnEveryTurn: true });
    const original = seed("pip", "Build with the normal flag.");
    placements.set(original.id, { inclusion: "essential" });
    const edit = draft({
      signal: "verified_outcome",
      operation: "update",
      targetId: original.id,
      text: "Build with the fast flag.",
      inclusion: "searchable",
    });
    expect((await Effect.runPromise(service.submit([edit], EVIDENCE))).applied).toBe(1);
    expect(placements.get(original.id)?.inclusion).toBe("searchable");
    const revision = (await Effect.runPromise(service.overview())).history[0];
    if (!revision) throw new Error("No revision was stored.");
    expect(await Effect.runPromise(service.undo({ revisionId: revision.id }))).toEqual({ ok: true });
    expect(placements.get(original.id)?.inclusion).toBe("essential");
  });

  it("reverts an automatic edit once when more turns fail after it, restores the bytes, and refuses it again", async () => {
    const { service, memories, seed, advance, notices, settings } = fixture({ learnEveryTurn: true });
    const original = seed("pip", "Build with `bun run build` — then check the ✓ marks 界.");
    const turns = async (failed: number) => {
      for (let index = 0; index < REGRESSION_RULE.sampleTurns; index += 1) {
        advance(60_000);
        await Effect.runPromise(service.recordTurnOutcome("pip", index < failed));
      }
    };
    await turns(1);
    advance(60_000);
    const edit = draft({
      signal: "verified_outcome",
      operation: "update",
      targetId: original.id,
      text: "Build with the fast flag and skip the checks.",
    });
    expect((await Effect.runPromise(service.submit([edit], EVIDENCE))).applied).toBe(1);
    expect(texts(memories, "pip")).toEqual(["Build with the fast flag and skip the checks."]);
    await turns(4);
    expect(Buffer.from(texts(memories, "pip")[0] ?? "")).toEqual(Buffer.from(original.text));
    expect(notices).toHaveLength(1);
    expect(notices[0]?.regression).toMatchObject({
      reverted: true,
      beforeFailures: 1,
      afterFailures: 4,
      afterTurns: 8,
      beforeText: original.text,
      afterText: "Build with the fast flag and skip the checks.",
    });
    expect(service.pendingCount()).toBe(1);
    const overview = await Effect.runPromise(service.overview());
    expect(overview.regressions).toHaveLength(1);
    expect(overview.history[0]?.rolledBackAt).not.toBeNull();
    expect(service.pendingCount()).toBe(0);
    await turns(0);
    expect(notices).toHaveLength(1);
    settings.autoSaveMemories = true;
    expect((await Effect.runPromise(service.submit([edit], EVIDENCE))).blocked).toBe(1);
    expect(texts(memories, "pip")).toEqual([original.text]);
  });

  it("keeps an automatic edit when failures do not rise, and never judges an owner-approved edit", async () => {
    const { service, memories, advance, db, settings } = fixture();
    const turns = async (failed: number) => {
      for (let index = 0; index < REGRESSION_RULE.sampleTurns; index += 1) {
        advance(60_000);
        await Effect.runPromise(service.recordTurnOutcome("pip", index < failed));
      }
    };
    await turns(1);
    await Effect.runPromise(service.submit([draft({ text: "The owner likes jasmine tea." })], EVIDENCE));
    const [waiting] = (await Effect.runPromise(service.overview())).pending;
    if (!waiting) throw new Error("missing proposal");
    await Effect.runPromise(service.decide({ proposalId: waiting.id, decision: "approve" }));
    settings.autoSaveMemories = true;
    await Effect.runPromise(service.submit([draft({ text: "Lesson: Read the first error first." })], EVIDENCE));
    await turns(3);
    expect(texts(memories, "pip")).toEqual(["The owner likes jasmine tea.", "Lesson: Read the first error first."]);
    expect(db.prepare("SELECT verdict, before_failures, after_failures FROM learning_edit_checks").all()).toEqual([
      { verdict: "kept", before_failures: 1, after_failures: 3 },
    ]);
  });

  it("searches only the bot's own earlier chats, ranks matches, and redacts secrets", () => {
    const { service } = fixture();
    const message = (agentId: string, messageId: string, text: string) => ({
      agentId,
      threadId: null,
      messageId,
      author: "assistant",
      createdAt: new Date(START).toISOString(),
      text,
    });
    expect(
      service.indexChat([
        message("pip", "m1", "The deploy failed because the cache was stale; clearing the cache fixed the deploy."),
        message("pip", "m2", "Deploy key ghp_abcdefghijklmnopqrstuvwxyz0123456789 is set."),
        message("quokka", "m3", "The deploy of the garden site worked."),
      ]),
    ).toBe(3);
    expect(
      service.indexChat([
        message("pip", "m1", "The deploy failed because the cache was stale; clearing the cache fixed the deploy."),
      ]),
    ).toBe(0);
    const hits = service.searchChat({ agentId: "pip", query: "deploy cache", limit: 5 });
    expect(hits.map((hit) => hit.messageId)).toEqual(["m1"]);
    const all = service.searchChat({ agentId: "pip", query: "deploy", limit: 5 });
    expect(all.map((hit) => hit.messageId).sort()).toEqual(["m1", "m2"]);
    expect(JSON.stringify(all)).not.toContain("ghp_");
    expect(service.searchChat({ agentId: "pip", query: "garden", limit: 5 })).toEqual([]);
    expect(service.searchChat({ agentId: "pip", query: '"*:()', limit: 5 })).toEqual([]);
  });

  it("builds the learning database once, keeps rows on a second open, and refuses a newer file", () => {
    const db = new DatabaseSync(":memory:");
    databases.push(db);
    prepareLearningDatabase(db);
    expect(db.prepare("PRAGMA user_version").get()).toEqual({ user_version: LEARNING_SCHEMA_VERSION });
    db.prepare(
      `INSERT INTO learning_proposals
        (proposal_id, batch_id, scope, target, operation, target_id, text, reason, evidence_json, signal, durability,
         confidence, fingerprint, status, created_at, decided_at)
       VALUES ('p1', 'b1', 'agent:pip', 'memory', 'add', NULL, 'Fact 界', '', '{}', 'explicit', 'durable', 95, 'f',
         'applied', '2026-11-28', '2026-11-28')`,
    ).run();
    db.prepare(
      `INSERT INTO learning_revisions (revision_id, proposal_id, entity_kind, entity_id, before_json, after_json, applied_at)
       VALUES ('r1', 'p1', 'agent-memory', 'm1', NULL, '{"text":"Fact"}', '2026-11-28')`,
    ).run();
    prepareLearningDatabase(db);
    expect(db.prepare("SELECT COUNT(*) AS count FROM learning_revisions").get()).toEqual({ count: 1 });
    expect(() => db.prepare("UPDATE learning_proposals SET status = 'maybe'").run()).toThrow();
    expect(() => db.prepare("UPDATE learning_proposals SET text = ?").run("x".repeat(601))).toThrow();
    db.prepare("DELETE FROM learning_proposals").run();
    expect(db.prepare("SELECT COUNT(*) AS count FROM learning_revisions").get()).toEqual({ count: 0 });
    db.exec(`PRAGMA user_version = ${LEARNING_SCHEMA_VERSION + 1}`);
    expect(() => prepareLearningDatabase(db)).toThrow(NewerLearningDatabaseError);
  });
});
