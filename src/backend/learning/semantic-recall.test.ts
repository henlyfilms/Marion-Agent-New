// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Embedder, Embeddings } from "./embedder";
import { prepareLearningDatabase } from "./learning-database";
import { LearningStore } from "./learning-store";
import { LearningVectorStore } from "./learning-vector-store";
import { SEMANTIC_LIMITS, type SemanticItem, SemanticRecall } from "./semantic-recall";

const databases: DatabaseSync[] = [];

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  for (const db of databases.splice(0)) db.close();
});

function fixture(embedder: Embedder) {
  const db = new DatabaseSync(":memory:");
  databases.push(db);
  prepareLearningDatabase(db);
  const store = new LearningStore(() => db);
  const vectors = new LearningVectorStore(() => db);
  const items: SemanticItem[] = [];
  const recall = new SemanticRecall({
    vectors,
    embedder,
    items: () => Effect.sync(() => [...items]),
    redact: (text) => text,
  });
  let next = 0;
  const say = (text: string) =>
    store.indexChatMessages([
      {
        agentId: "pip",
        threadId: null,
        messageId: `m${++next}`,
        author: "user",
        createdAt: new Date(Date.now() + next).toISOString(),
        text,
      },
    ]);
  return { recall, vectors, say, items };
}

const answer = (texts: readonly string[]): Embeddings => ({
  model: "fake@1",
  vectors: texts.map((text) => [text.length, 1, 0]),
});

describe("SemanticRecall background passes", () => {
  it("ends a pass that the memory guard refuses, so the next nudge runs a new pass", async () => {
    let refuse = true;
    const calls: string[][] = [];
    const { recall, vectors, say } = fixture({
      embed: (texts) =>
        Effect.sync(() => {
          calls.push([...texts]);
          return refuse ? null : answer(texts);
        }),
    });
    say("The ferry leaves at noon.");
    recall.start();
    await vi.advanceTimersByTimeAsync(SEMANTIC_LIMITS.nudgeMs);
    expect(calls).toEqual([["The ferry leaves at noon."], ["ok"]]);
    expect(recall.passRunning()).toBe(false);
    expect(vectors.count("fake@1")).toBe(0);
    refuse = false;
    recall.nudge();
    await vi.advanceTimersByTimeAsync(SEMANTIC_LIMITS.nudgeMs);
    expect(calls.slice(2)).toEqual([["The ferry leaves at noon."]]);
    expect(vectors.count("fake@1")).toBe(1);
    await Effect.runPromise(recall.stop());
  });

  it("runs one more pass for a nudge that comes while a pass is running", async () => {
    const waiting: (() => void)[] = [];
    const calls: string[][] = [];
    const { recall, vectors, say, items } = fixture({
      embed: (texts) =>
        Effect.promise(
          () =>
            new Promise<Embeddings>((done) => {
              calls.push([...texts]);
              waiting.push(() => done(answer(texts)));
            }),
        ),
    });
    say("First message.");
    recall.start();
    await vi.advanceTimersByTimeAsync(SEMANTIC_LIMITS.nudgeMs);
    expect(recall.passRunning()).toBe(true);
    items.push({ kind: "agent-memory", id: "mem-1", ownerId: "pip", text: "Saved while the pass runs." });
    recall.nudge();
    await vi.advanceTimersByTimeAsync(SEMANTIC_LIMITS.nudgeMs);
    expect(calls).toHaveLength(1);
    waiting.shift()?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(recall.passRunning()).toBe(false);
    await vi.advanceTimersByTimeAsync(SEMANTIC_LIMITS.nudgeMs);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(["Saved while the pass runs."]);
    waiting.shift()?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(vectors.count("fake@1")).toBe(2);
    await Effect.runPromise(recall.stop());
  });
});
