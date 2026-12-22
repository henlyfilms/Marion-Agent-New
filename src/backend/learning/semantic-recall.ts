import { createMarionLogger } from "@marion/logging";
import { Effect, Fiber, Option } from "effect";
import type { Embedder, Embeddings } from "./embedder";
import type { ChatScopeFilter, LearningVectorStore, VectorKind, VectorRow } from "./learning-vector-store";
import { contentHash, cosine, normalizedVector, type ScoredId } from "./semantic-vectors";

const logger = createMarionLogger("semantic-recall");

export const SEMANTIC_LIMITS = {
  batch: 16,
  batchesPerPass: 4,
  chatScan: 64,
  candidates: 10_000,
  floor: 0.4,
  queryWaitMs: 400,
  queryCache: 64,
  passIntervalMs: 60_000,
  nudgeMs: 2_000,
} as const;

export type ItemVectorKind = Exclude<VectorKind, "chat">;

export interface SemanticItem {
  readonly kind: ItemVectorKind;
  readonly id: string;
  readonly ownerId: string;
  readonly text: string;
}

export interface QueryVector {
  readonly model: string;
  readonly vector: Float32Array;
}

export interface SemanticRecallOptions {
  readonly vectors: LearningVectorStore;
  readonly embedder: Embedder;
  readonly items: () => Effect.Effect<readonly SemanticItem[]>;
  readonly redact: (text: string) => string;
  readonly lastModel?: () => string | null;
  readonly queryWaitMs?: number;
  readonly now?: () => number;
}

interface PendingVector {
  readonly kind: VectorKind;
  readonly entityId: string;
  readonly ownerId: string;
  readonly text: string;
  readonly hash: string;
}

const ITEM_KINDS: readonly ItemVectorKind[] = ["agent-memory", "universal-memory", "skill"];

const PROBE_TEXT = "ok";

function refusedKey(entry: PendingVector): string {
  return JSON.stringify([entry.kind, entry.entityId, entry.hash]);
}

export class SemanticRecall {
  readonly #options: SemanticRecallOptions;
  readonly #queries = new Map<string, QueryVector>();
  readonly #refused = new Set<string>();
  #known: string | null | undefined = undefined;
  #pass: Fiber.Fiber<number> | null = null;
  #running = false;
  #again = false;
  #timer: ReturnType<typeof setInterval> | null = null;
  #nudge: ReturnType<typeof setTimeout> | null = null;
  #stopped = false;

  constructor(options: SemanticRecallOptions) {
    this.#options = options;
  }

  get #model(): string | null {
    if (this.#known === undefined) this.#known = this.#options.lastModel?.() ?? null;
    return this.#known;
  }

  model(): string | null {
    return this.#model;
  }

  start(): void {
    if (this.#timer || this.#stopped) return;
    this.#timer = setInterval(() => this.#runPass(), SEMANTIC_LIMITS.passIntervalMs);
    this.#timer.unref();
    this.nudge();
  }

  nudge(): void {
    if (this.#nudge || this.#stopped || !this.#timer) return;
    this.#nudge = setTimeout(() => {
      this.#nudge = null;
      this.#runPass();
    }, SEMANTIC_LIMITS.nudgeMs);
    this.#nudge.unref();
  }

  stop(): Effect.Effect<void> {
    return Effect.suspend(() => {
      this.#stopped = true;
      if (this.#timer) clearInterval(this.#timer);
      if (this.#nudge) clearTimeout(this.#nudge);
      this.#timer = null;
      this.#nudge = null;
      this.#again = false;
      const pass = this.#pass;
      this.#pass = null;
      return pass ? Fiber.interrupt(pass).pipe(Effect.asVoid) : Effect.void;
    });
  }

  #runPass(): void {
    if (this.#stopped) return;
    if (this.#running) {
      this.#again = true;
      return;
    }
    this.#running = true;
    this.#again = false;
    const fiber = Effect.runFork(
      this.refresh().pipe(
        Effect.catchCause((cause) =>
          Effect.sync(() => {
            logger.warn("Could not add meaning search vectors.", { error: cause });
            return 0;
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            this.#running = false;
            this.#pass = null;
            if (this.#again && !this.#stopped) {
              this.#again = false;
              this.nudge();
            }
          }),
        ),
      ),
    );
    if (this.#running) this.#pass = fiber;
  }

  passRunning(): boolean {
    return this.#running;
  }

  #modelSeen(model: string): void {
    if (this.#model === model) return;
    const removed = this.#options.vectors.forgetOtherModels(model);
    this.#queries.clear();
    this.#refused.clear();
    if (this.#model !== null || removed > 0)
      logger.info("The local embedding model changed, so meaning search makes new vectors.", { removed });
    this.#known = model;
  }

  readonly queryVector = Effect.fn("SemanticRecall.queryVector")(function* (this: SemanticRecall, query: string) {
    const text = this.#options.redact(query.trim());
    if (!text) return null;
    const cached = this.#queries.get(text);
    if (cached && cached.model === this.#model) return cached;
    const answer = yield* this.#options.embedder
      .embed([text], "query")
      .pipe(Effect.timeoutOption(this.#options.queryWaitMs ?? SEMANTIC_LIMITS.queryWaitMs));
    if (Option.isNone(answer) || answer.value === null) return null;
    const vector = normalizedVector(answer.value.vectors[0] ?? []);
    if (!vector) return null;
    this.#modelSeen(answer.value.model);
    const result: QueryVector = { model: answer.value.model, vector };
    this.#queries.set(text, result);
    if (this.#queries.size > SEMANTIC_LIMITS.queryCache) {
      const oldest = this.#queries.keys().next();
      if (!oldest.done) this.#queries.delete(oldest.value);
    }
    return result;
  }).bind(this);

  cachedQuery(query: string): QueryVector | null {
    const cached = this.#queries.get(this.#options.redact(query.trim()));
    return cached && cached.model === this.#model ? cached : null;
  }

  nearestItems(kind: ItemVectorKind, owners: readonly string[] | null, query: QueryVector, limit: number): ScoredId[] {
    return this.#options.vectors.nearest(kind, owners, this.#search(query, limit));
  }

  similarity(leftKind: ItemVectorKind, leftId: string, rightKind: ItemVectorKind, rightId: string): number | null {
    const model = this.#model;
    if (model === null) return null;
    const left = this.#options.vectors.vectorOf(leftKind, leftId, model);
    const right = left ? this.#options.vectors.vectorOf(rightKind, rightId, model) : null;
    return left && right && left.length === right.length ? cosine(left, right) : null;
  }

  nearestChat(scope: ChatScopeFilter, query: QueryVector, limit: number): ScoredId[] {
    return this.#options.vectors.nearestChat(scope, this.#search(query, limit));
  }

  #search(query: QueryVector, limit: number) {
    return {
      model: query.model,
      query: query.vector,
      limit,
      floor: SEMANTIC_LIMITS.floor,
      candidates: SEMANTIC_LIMITS.candidates,
    };
  }

  readonly refresh = Effect.fn("SemanticRecall.refresh")(function* (this: SemanticRecall) {
    const vectors = this.#options.vectors;
    const items = yield* this.#options.items();
    let pending = this.#pendingItems(items);
    let embedded = 0;
    for (let batch = 0; batch < SEMANTIC_LIMITS.batchesPerPass; batch += 1) {
      if (this.#stopped) break;
      if (pending.length === 0) pending = this.#pendingChat(this.#model ?? "");
      if (pending.length === 0) break;
      const next = pending.slice(0, SEMANTIC_LIMITS.batch);
      pending = pending.slice(SEMANTIC_LIMITS.batch);
      const answer = yield* this.#embedEach(next);
      if (!answer) break;
      const changed = this.#model !== answer.model;
      this.#modelSeen(answer.model);
      const rows: VectorRow[] = next.flatMap((entry, index) => {
        const vector = normalizedVector(answer.vectors[index] ?? []);
        if (!vector) this.#refused.add(refusedKey(entry));
        return vector
          ? [{ kind: entry.kind, entityId: entry.entityId, ownerId: entry.ownerId, hash: entry.hash, vector }]
          : [];
      });
      vectors.save(answer.model, rows, new Date(this.#options.now?.() ?? Date.now()).toISOString());
      embedded += rows.length;
      if (changed) pending = this.#pendingItems(items);
    }
    return embedded;
  }).bind(this);

  readonly #embedEach = Effect.fn("SemanticRecall.embedEach")(function* (
    this: SemanticRecall,
    entries: readonly PendingVector[],
  ): Effect.fn.Return<Embeddings | null> {
    const embed = (texts: readonly string[]) => this.#options.embedder.embed(texts, "background");
    const together = yield* embed(entries.map((entry) => entry.text));
    if (together) return together;
    const working = yield* embed([PROBE_TEXT]);
    if (!working) return null;
    const vectors: (readonly number[])[] = [];
    for (const entry of entries) {
      if (this.#stopped) return null;
      const alone = yield* embed([entry.text]);
      const model = alone ?? (yield* embed([PROBE_TEXT]));
      if (model?.model !== working.model) return null;
      vectors.push(alone?.vectors[0] ?? []);
    }
    return { model: working.model, vectors };
  });

  #pendingItems(items: readonly SemanticItem[]): PendingVector[] {
    const vectors = this.#options.vectors;
    const pending: PendingVector[] = [];
    for (const kind of ITEM_KINDS) {
      const stored = this.#model === null ? new Map<string, string>() : vectors.hashes(kind, this.#model);
      const seen = new Set<string>();
      for (const item of items) {
        if (item.kind !== kind) continue;
        const text = this.#options.redact(item.text).trim();
        if (!text) continue;
        seen.add(item.id);
        const hash = contentHash(text);
        const entry = { kind, entityId: item.id, ownerId: item.ownerId, text, hash };
        if (stored.get(item.id) !== hash && !this.#refused.has(refusedKey(entry))) pending.push(entry);
      }
      vectors.forget(
        kind,
        [...stored.keys()].filter((id) => !seen.has(id)),
      );
    }
    return pending;
  }

  #pendingChat(model: string): PendingVector[] {
    const scan = SEMANTIC_LIMITS.chatScan + this.#refused.size;
    return this.#options.vectors.chatWithoutVectors(model, scan).flatMap((row) => {
      const text = this.#options.redact(row.text).trim();
      const entry = { kind: "chat" as const, entityId: row.key, ownerId: row.ownerId, text, hash: contentHash(text) };
      if (this.#refused.has(refusedKey(entry))) return [];
      if (text) return [entry];
      this.#refused.add(refusedKey(entry));
      return [];
    });
  }
}
