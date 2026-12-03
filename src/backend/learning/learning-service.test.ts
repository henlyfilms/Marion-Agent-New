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
import type { ProposalDraft } from "./learning-rules";
import { LearningService } from "./learning-service";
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
      create: (agentId, text) => {
        const created = memory(agentId, text);
        memories.set(agentId, [...(memories.get(agentId) ?? []), created]);
        return created;
      },
      update: (agentId, memoryId, text) => {
        const list = memories.get(agentId) ?? [];
        const found = list.find((entry) => entry.id === memoryId);
        if (!found) throw new Error("gone");
        const next = { ...found, text };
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
  const service = new LearningService({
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
  });
  return {
    db,
    service,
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
        [draft({ text: "The owner likes tea." }), draft({ text: "Use Opus only, never Codex, by default." })],
        EVIDENCE,
      ),
    );
    expect(summary.applied).toBe(1);
    expect(texts(memories, "pip")).toContain("The owner likes tea.");
    expect(texts(memories, "pip")).not.toContain("Use Opus only, never Codex, by default.");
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
          draft({ text: "Switch the provider to a cheaper model by default." }),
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
