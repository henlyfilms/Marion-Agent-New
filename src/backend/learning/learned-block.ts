import { isOwnerFact } from "./learning-rules";

const LEARNED_BLOCK_START = "<!-- marion:learned:start -->";
const LEARNED_BLOCK_END = "<!-- marion:learned:end -->";

export type LearnedFileKind = "user" | "memory";
export const LEARNED_FILE_KINDS: readonly LearnedFileKind[] = ["user", "memory"];

export const LEARNED_BLOCK_LIMITS: Readonly<Record<LearnedFileKind, number>> = { user: 6_000, memory: 12_000 };

export interface LearnedFileItem {
  readonly text: string;
  readonly site?: string | null | undefined;
  readonly updatedAt: string;
}

const LEADS: Record<LearnedFileKind, string> = {
  user: "Marion Agent writes this part: what it learned about the owner. Text outside the two markers is yours and never changes. Undo an item in Settings > Learning.",
  memory:
    "Marion Agent writes this part: what the agent learned from its chats. Text outside the two markers is yours and never changes. Undo an item in Settings > Learning.",
};
const NOTE_ROOM = 80;

export type LearnedBlockSplit =
  | { readonly kind: "none" }
  | { readonly kind: "damaged" }
  | { readonly kind: "found"; readonly before: string; readonly block: string; readonly after: string };

export function findLearnedBlock(text: string): LearnedBlockSplit {
  const start = text.indexOf(LEARNED_BLOCK_START);
  const end = text.indexOf(LEARNED_BLOCK_END);
  if (start < 0 && end < 0) return { kind: "none" };
  if (
    start < 0 ||
    end < start ||
    text.indexOf(LEARNED_BLOCK_START, start + 1) >= 0 ||
    text.indexOf(LEARNED_BLOCK_END, end + 1) >= 0
  )
    return { kind: "damaged" };
  const stop = end + LEARNED_BLOCK_END.length;
  return { kind: "found", before: text.slice(0, start), block: text.slice(start, stop), after: text.slice(stop) };
}

export function textOutsideLearnedBlock(text: string): string {
  const found = findLearnedBlock(text);
  if (found.kind !== "found") return text;
  const { before, after } = found;
  if (before === "") return after.startsWith("\n") ? after.slice(1) : after;
  if (after === "" && before.endsWith("\n")) return before.slice(0, -1);
  return before + (after.startsWith("\n") ? after.slice(1) : after);
}

export function withLearnedBlock(text: string, block: string | null): string | null {
  const found = findLearnedBlock(text);
  if (found.kind === "damaged") return null;
  if (block === null) return textOutsideLearnedBlock(text);
  if (found.kind === "found") return found.before + block + found.after;
  if (text === "" || text.endsWith("\n")) return `${text}${block}\n`;
  return `${text}\n${block}`;
}

function line(item: LearnedFileItem): string {
  const text = item.text
    .replace(/<!--|-->/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return `- ${item.site ? `${item.site}: ` : ""}${text}`;
}

export function learnedBlock(kind: LearnedFileKind, items: readonly LearnedFileItem[]): string | null {
  const newest = items
    .filter((item) => (kind === "user") === isOwnerFact(item))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const lines = [...new Set(newest.map(line))].filter((entry) => entry.length > 2);
  if (lines.length === 0) return null;
  const kept: string[] = [];
  let size = LEARNED_BLOCK_START.length + LEARNED_BLOCK_END.length + LEADS[kind].length + NOTE_ROOM;
  for (const entry of lines) {
    if (size + entry.length + 1 > LEARNED_BLOCK_LIMITS[kind]) break;
    size += entry.length + 1;
    kept.push(entry);
  }
  const left = lines.length - kept.length;
  return [
    LEARNED_BLOCK_START,
    LEADS[kind],
    ...kept,
    ...(left > 0 ? [`- And ${left} older items, which only Marion Agent shows.`] : []),
    LEARNED_BLOCK_END,
  ].join("\n");
}
