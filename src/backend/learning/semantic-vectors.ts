import { createHash } from "node:crypto";

const RANK_FUSION_OFFSET = 60;

export function contentHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 32);
}

export function normalizedVector(values: readonly number[]): Float32Array | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (const value of values) {
    if (!Number.isFinite(value)) return null;
    sum += value * value;
  }
  if (sum === 0) return null;
  const length = Math.sqrt(sum);
  return Float32Array.from(values, (value) => value / length);
}

export function vectorBytes(vector: Float32Array): Uint8Array {
  const view = new DataView(new ArrayBuffer(vector.length * 4));
  for (let index = 0; index < vector.length; index += 1) view.setFloat32(index * 4, vector[index] ?? 0, true);
  return new Uint8Array(view.buffer);
}

export function vectorFromBytes(bytes: Uint8Array): Float32Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const vector = new Float32Array(Math.floor(bytes.byteLength / 4));
  for (let index = 0; index < vector.length; index += 1) vector[index] = view.getFloat32(index * 4, true);
  return vector;
}

export function cosine(left: Float32Array, right: Float32Array): number {
  if (left.length !== right.length) return 0;
  let sum = 0;
  for (let index = 0; index < left.length; index += 1) sum += (left[index] ?? 0) * (right[index] ?? 0);
  return sum;
}

export interface ScoredId {
  readonly id: string;
  readonly score: number;
}

export function nearestOf(
  query: Float32Array,
  candidates: Iterable<{ readonly id: string; readonly vector: Float32Array }>,
  limit: number,
  floor: number,
): ScoredId[] {
  const best: ScoredId[] = [];
  for (const candidate of candidates) {
    const score = cosine(query, candidate.vector);
    if (score < floor) continue;
    if (best.length === limit && score <= (best.at(-1)?.score ?? -1)) continue;
    const at = best.findIndex((entry) => entry.score < score);
    best.splice(at === -1 ? best.length : at, 0, { id: candidate.id, score });
    if (best.length > limit) best.pop();
  }
  return best;
}

export function fusedRanking(lists: readonly (readonly string[])[], limit: number): string[] {
  const scores = new Map<string, number>();
  const firstSeen = new Map<string, number>();
  let order = 0;
  for (const list of lists)
    list.forEach((id, rank) => {
      scores.set(id, (scores.get(id) ?? 0) + 1 / (RANK_FUSION_OFFSET + rank + 1));
      if (!firstSeen.has(id)) firstSeen.set(id, order++);
    });
  return [...scores.entries()]
    .sort((left, right) => right[1] - left[1] || (firstSeen.get(left[0]) ?? 0) - (firstSeen.get(right[0]) ?? 0))
    .slice(0, limit)
    .map(([id]) => id);
}
